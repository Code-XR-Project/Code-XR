/**
 * Trains the failure predictor on one project (#1037, docs/forecast/failure-prediction.md):
 * prepares a private Python environment with the optional ML packages, fetches
 * the pinned base model, runs `python -m failure_prediction.project` and
 * reports its progress. vscode-free: the VS Code extension and the IDE call
 * `trainFailurePredictor` through thin adapters that only ask for consent and
 * show progress.
 *
 * Everything lives under one host folder (`home`):
 *
 *   home/venv/                         the ML environment (torch, transformers, peft)
 *   home/models/smollm2-135m-instruct/ the base model, every file checked by SHA-256
 *   home/projects/<repo hash>/         job, samples, predictions and LoRA adapter of one repository
 *
 * Nothing is uploaded: the only network use is the one-time package install
 * (PyPI, or the PyTorch CPU index on Linux) and the model download, both
 * behind the host's consent prompt.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';

/** Pinned versions (backend/requirements-ml.txt says the same; a test keeps them equal). */
export const FAILURE_PREDICTOR_PACKAGES = Object.freeze([
    'torch==2.15.0',
    'transformers==5.27.1',
    'peft==0.22.0',
    'safetensors==0.8.0',
]);

/** Linux wheels of torch on PyPI bundle CUDA (~2.5 GB); the CPU index serves the same version without it. */
export const TORCH_CPU_INDEX = 'https://download.pytorch.org/whl/cpu';

/**
 * The base model: SmolLM2-135M-Instruct (Apache-2.0), the files of the
 * `ai/smollm2:135m-safetensors` OCI artifact on Docker Hub. Content-addressed:
 * a file whose SHA-256 differs is rejected, whichever source served it.
 */
export const FAILURE_BASE_MODEL = Object.freeze({
    id: 'smollm2-135m-instruct',
    label: 'SmolLM2-135M-Instruct',
    licence: 'Apache-2.0',
    bytes: 272_444_000,
    ociRepository: 'ai/smollm2',
    huggingFace: 'HuggingFaceTB/SmolLM2-135M-Instruct',
    files: Object.freeze([
        { name: 'config.json', size: 861, sha256: '8eb740e8bbe4cff95ea7b4588d17a2432deb16e8075bc5828ff7ba9be94d982a' },
        { name: 'generation_config.json', size: 132, sha256: '87b916edaaab66b3899b9d0dd0752727dff6666686da0504d89ae0a6e055a013' },
        { name: 'merges.txt', size: 466391, sha256: '0b54e8aa4e53d5383e2e4bc635a56b43f9647f7b13832d5d9ecd8f82dac4f510' },
        { name: 'model.safetensors', size: 269060552, sha256: '5af571cbf074e6d21a03528d2330792e532ca608f24ac70a143f6b369968ab8c' },
        { name: 'special_tokens_map.json', size: 655, sha256: '2b7379f3ae813529281a5c602bc5a11c1d4e0a99107aaa597fe936c1e813ca52' },
        { name: 'tokenizer.json', size: 2104556, sha256: '9ca9acddb6525a194ec8ac7a87f24fbba7232a9a15ffa1af0c1224fcd888e47c' },
        { name: 'tokenizer_config.json', size: 3764, sha256: '4ec77d44f62efeb38d7e044a1db318f6a939438425312dfa333b8382dbad98df' },
        { name: 'vocab.json', size: 800662, sha256: '82b84012e3add4d01d12ba14442026e49b8cbbaead1f79ecf3d919784f82dc79' },
    ]),
});

export interface FailurePredictorProgress {
    /** 'environment' | 'model' | 'backtest' | 'final' | 'predict' */
    phase: string;
    message: string;
    /** 0..1 over the whole job when known. */
    fraction?: number;
}

export interface FailurePredictorOptions {
    /** Host folder for the environment, the model and the per-project files. */
    home: string;
    /** A Python 3.10+ the ML environment is created from (the managed venv's interpreter does). */
    python: string;
    /** The backend source root holding `failure_prediction/` (resolveBackendScriptPath). */
    backendRoot: string;
    /** Folder of the job written by ForecastService.prepareFailureJob. */
    jobFolder: string;
    /** A local model folder to use instead of downloading one (setting). */
    baseModelPath?: string;
    onProgress?: (progress: FailurePredictorProgress) => void;
    signal?: AbortSignal;
    /** Tests replace the network and processes. */
    fetchImpl?: typeof fetch;
    platform?: NodeJS.Platform;
    /** Skip the project's back-test (halves the time; the panel then shows no comparison). */
    skipBacktest?: boolean;
}

/** The per-repository folder of a project's job and predictions. */
export function failureProjectFolder(home: string, repositoryRoot: string): string {
    const key = path.resolve(repositoryRoot).replace(/\\/g, '/').toLowerCase();
    return path.join(home, 'projects', crypto.createHash('sha1').update(key).digest('hex').slice(0, 16));
}

export function venvPython(home: string, platform: NodeJS.Platform = process.platform): string {
    return platform === 'win32' ? path.join(home, 'venv', 'Scripts', 'python.exe') : path.join(home, 'venv', 'bin', 'python');
}

/** The pip arguments that install the ML packages (CPU torch on Linux). */
export function pipInstallArgs(platform: NodeJS.Platform = process.platform): string[] {
    const args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input'];
    if (platform === 'linux') { args.push('--extra-index-url', TORCH_CPU_INDEX); }
    return [...args, ...FAILURE_PREDICTOR_PACKAGES];
}

interface ProcessResult { code: number | null; stdout: string; stderr: string }

function run(command: string, args: string[], options: { cwd?: string; signal?: AbortSignal; onLine?: (line: string) => void; env?: NodeJS.ProcessEnv }): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        let rest = '';
        const abort = () => { child.kill(); };
        options.signal?.addEventListener('abort', abort, { once: true });
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            stdout += chunk;
            const lines = (rest + chunk).split(/\r?\n/);
            rest = lines.pop() ?? '';
            lines.forEach((line) => options.onLine?.(line));
        });
        child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-20_000); });
        child.on('error', reject);
        child.on('close', (code) => {
            options.signal?.removeEventListener('abort', abort);
            if (rest) { options.onLine?.(rest); }
            if (options.signal?.aborted) { reject(new Error('Cancelled.')); return; }
            resolve({ code, stdout, stderr });
        });
    });
}

/** Whether the ML environment exists and imports torch, transformers and peft. */
export async function isEnvironmentReady(home: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
    const python = venvPython(home, platform);
    if (!fs.existsSync(python)) { return false; }
    const result = await run(python, ['-c', 'import torch, transformers, peft; print("ok")'], {}).catch(() => null);
    return !!result && result.code === 0 && result.stdout.includes('ok');
}

export async function ensureEnvironment(options: FailurePredictorOptions): Promise<void> {
    const platform = options.platform ?? process.platform;
    if (await isEnvironmentReady(options.home, platform)) { return; }
    const report = (message: string) => options.onProgress?.({ phase: 'environment', message });
    const version = await run(options.python, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { signal: options.signal });
    const [major, minor] = version.stdout.trim().split('.').map(Number);
    if (version.code !== 0 || !(major > 3 || (major === 3 && minor >= 10))) {
        throw new Error(`The failure predictor needs Python 3.10 or newer; ${options.python} is ${version.stdout.trim() || 'not runnable'}.`);
    }
    report('Creating the Python environment for the failure predictor...');
    const venv = await run(options.python, ['-m', 'venv', path.join(options.home, 'venv')], { signal: options.signal });
    if (venv.code !== 0) { throw new Error(`Could not create the environment: ${venv.stderr.trim().slice(-400)}`); }
    report('Installing torch, transformers and peft (about 250 MB, once)...');
    const pip = await run(venvPython(options.home, platform), pipInstallArgs(platform), { signal: options.signal, onLine: (line) => { if (/^(Collecting|Installing|Successfully)/.test(line)) { report(line.slice(0, 120)); } } });
    if (pip.code !== 0) { throw new Error(`Installing the ML packages failed: ${pip.stderr.trim().slice(-600)}`); }
}

function sha256File(file: string): string {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Whether every pinned file of the base model is present with the right hash. */
export function isModelReady(folder: string): boolean {
    return FAILURE_BASE_MODEL.files.every((file) => {
        const target = path.join(folder, file.name);
        try {
            return fs.statSync(target).size === file.size && sha256File(target) === file.sha256;
        } catch {
            return false;
        }
    });
}

async function dockerToken(fetchImpl: typeof fetch): Promise<string> {
    const response = await fetchImpl(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${FAILURE_BASE_MODEL.ociRepository}:pull`);
    if (!response.ok) { throw new Error(`Docker Hub token: HTTP ${response.status}`); }
    return ((await response.json()) as { token: string }).token;
}

type PinnedFile = typeof FAILURE_BASE_MODEL.files[number];

/** One pinned file from the first source that serves the right bytes; false when none did. */
async function downloadPinnedFile(file: PinnedFile, target: string, token: string | null, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<boolean> {
    const sources: Array<{ url: string; headers: Record<string, string> }> = [
        ...(token ? [{ url: `https://registry-1.docker.io/v2/${FAILURE_BASE_MODEL.ociRepository}/blobs/sha256:${file.sha256}`, headers: { Authorization: `Bearer ${token}` } }] : []),
        { url: `https://huggingface.co/${FAILURE_BASE_MODEL.huggingFace}/resolve/main/${file.name}`, headers: {} },
    ];
    for (const source of sources) {
        try {
            const response = await fetchImpl(source.url, { headers: source.headers, signal, redirect: 'follow' });
            if (!response.ok) { continue; }
            const bytes = Buffer.from(await response.arrayBuffer());
            if (crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) { continue; }
            await fs.promises.writeFile(target, bytes);
            return true;
        } catch (error) {
            if (signal?.aborted) { throw new Error('Cancelled.'); }
            void error;
        }
    }
    return false;
}

/** Downloads the pinned base model (Docker Hub first, Hugging Face as fallback) and checks every hash. */
export async function ensureBaseModel(options: FailurePredictorOptions): Promise<string> {
    if (options.baseModelPath) {
        if (!fs.existsSync(path.join(options.baseModelPath, 'config.json'))) {
            throw new Error(`No model found in ${options.baseModelPath} (config.json is missing).`);
        }
        return options.baseModelPath;
    }
    const folder = path.join(options.home, 'models', FAILURE_BASE_MODEL.id);
    if (isModelReady(folder)) { return folder; }
    const fetchImpl = options.fetchImpl ?? fetch;
    await fs.promises.mkdir(folder, { recursive: true });
    const token = await dockerToken(fetchImpl).catch(() => null);
    let done = 0;
    for (const file of FAILURE_BASE_MODEL.files) {
        const target = path.join(folder, file.name);
        const present = fs.existsSync(target) && sha256File(target) === file.sha256;
        if (!present) {
            options.onProgress?.({ phase: 'model', message: `Downloading ${FAILURE_BASE_MODEL.label}: ${file.name}`, fraction: done / FAILURE_BASE_MODEL.bytes });
            if (!(await downloadPinnedFile(file, target, token, fetchImpl, options.signal))) {
                throw new Error(`Could not download ${file.name} of ${FAILURE_BASE_MODEL.label} with the expected SHA-256 (Docker Hub and Hugging Face tried). Set a local model folder in the settings instead.`);
            }
        }
        done += file.size;
    }
    return folder;
}

/** Parses one progress line of the Python trainer. */
export function parseTrainerLine(line: string, steps: number): FailurePredictorProgress | null {
    let event: { event?: string; phase?: string; step?: number; steps?: number; message?: string };
    try { event = JSON.parse(line); } catch { return null; }
    if (event.event !== 'progress' || !event.phase) { return null; }
    const text = event.message ?? '';
    const inner = /step (\d+)\/(\d+)/.exec(text);
    const within = inner ? Number(inner[1]) / Math.max(1, Number(inner[2])) : 0;
    const fraction = Math.min(1, ((event.step ?? 1) - 1 + within) / Math.max(1, event.steps ?? steps));
    return { phase: event.phase, message: inner ? trainerStepMessage(event.phase, inner[1], inner[2]) : text, fraction };
}

function trainerStepMessage(phase: string, step: string, total: string): string {
    return `${phase === 'backtest' ? 'Back-test' : 'Fine-tuning'}: step ${step} of ${total}`;
}

/**
 * The whole job: environment, model, trainer. Resolves with the path of the
 * predictions file (`failure-predictions.json` in the job folder); the
 * forecast picks it up on its next run.
 */
export async function trainFailurePredictor(options: FailurePredictorOptions): Promise<string> {
    await fs.promises.mkdir(options.home, { recursive: true });
    await ensureEnvironment(options);
    const base = await ensureBaseModel(options);
    const out = path.join(options.jobFolder, 'failure-predictions.json');
    const steps = options.skipBacktest ? 2 : 3;
    const args = ['-m', 'failure_prediction.project', '--job', path.join(options.jobFolder, 'job.json'), '--base', base, '--out', out,
        ...(options.skipBacktest ? ['--skip-backtest'] : [])];
    let lastError = '';
    const result = await run(venvPython(options.home, options.platform), args, {
        cwd: options.backendRoot,
        signal: options.signal,
        env: { ...process.env, PYTHONUNBUFFERED: '1', TOKENIZERS_PARALLELISM: 'false', HF_HUB_OFFLINE: '1' },
        onLine: (line) => {
            const progress = parseTrainerLine(line, steps);
            if (progress) { options.onProgress?.(progress); }
            if (line.includes('"event": "error"')) { try { lastError = JSON.parse(line).message; } catch { /* keep */ } }
        },
    });
    if (result.code !== 0) {
        throw new Error(lastError || `The trainer failed (exit ${result.code}): ${result.stderr.trim().split(/\r?\n/).slice(-3).join(' ')}`);
    }
    return out;
}
