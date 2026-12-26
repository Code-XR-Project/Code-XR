import * as path from 'path';
import * as cp from 'child_process';
import * as fs from 'fs';
import { UnifiedAnalysisSession } from '../session/analysisSession';
import { VenvManager } from '../../python-env/venvManager';
import { getBackendScriptCandidates, resolveBackendScriptPath } from '../../host/backendScriptPath';
import { hostPathsFromContext, type ExtensionContextPaths } from '../../host/hostPaths';
import { StderrLines, type ClassifiedStderrLine, type FileLimit } from './pythonStderrStream';
import { EXCLUDED_FOLDERS_VARIABLE, excludedFoldersValue } from '../watchers/excludedFolders';
import { currentLaunchSignal } from '../launch/launchControl';
import { getLogger } from '../../../platform/logging/sink';
import type { HostProgress } from '../../host/codeXRHost';
import { getHost } from '../../host/hostRegistry';

const logger = getLogger('EXECUTE_PYTHON');

/**
 * What every ExecutePython entry point resolves: the backend's parsed JSON
 * payload, or (for the raw entry points: schema and dependencies) a
 * PythonScriptFailure record. Its shape depends on the mode (an XR record
 * array, a LivePanel object, the DOM parser's object, the schema...) and
 * each caller reads the fields of its own mode, so the boundary stays open
 * in this one alias rather than in an `any` per method. Narrowing it per
 * caller is follow-up work outside this module.
 */
type PythonPayload = any;

/** The HTML DOM parser fails a run with a truthy `error` field (or no outcome at all). */
function domFailureOf(result: unknown): { error?: string } | undefined {
    if (!result) {
        return {};
    }
    return (result as { error?: string }).error ? result as { error?: string } : undefined;
}

/** What a run reports while it goes: its progress and, for a folder that is too big, the part it analyses. */
interface RunReporter extends HostProgress {
    fileLimit?(limit: FileLimit): void;
}

function tellFileLimit({ kept, found }: FileLimit): void {
    const count = (value: number): string => value.toLocaleString('en-US');
    void getHost().notifier.notify('warning', `This folder has ${count(found)} source files and one analysis takes ${count(kept)}: the others are not shown. Analyze a subfolder to see them.`);
}

/** An analysis of a folder without code opens an empty scene: this says why. A silent run does not say it. */
function tellNoSourceFiles(session: UnifiedAnalysisSession): void {
    const folder = path.basename(session.targetPath);
    void getHost().notifier.notify('warning', session.isDeep
        ? `There are no source files that Code-XR can analyze in "${folder}".`
        : `There are no source files directly in "${folder}", and its subfolders were not analyzed. Use the Deep analysis to include them.`);
}

/** How a spawned backend process ended, before its output is interpreted. */
type SpawnOutcome =
    | { kind: 'spawn-error'; error: Error }
    | { kind: 'closed'; code: number | null; stdout: string; stderr: string };

/** The record executePythonScript resolves instead of throwing when a run fails. */
interface PythonScriptFailure {
    success: false;
    error?: string;
    rawOutput?: string;
    stderr?: string;
    stdout?: string;
}

/**
 * The failure carried by a script outcome, or `undefined` when the outcome
 * counts as a payload: any truthy value whose `success` is not `false`.
 * A falsy outcome is a failure with no message.
 */
function scriptFailureOf(result: unknown): Partial<PythonScriptFailure> | undefined {
    if (!result) {
        return {};
    }
    return (result as { success?: unknown }).success === false ? result as PythonScriptFailure : undefined;
}

/** Logs one line of the backend's stderr and passes on what it tells about the run. */
function tellRunLine(line: ClassifiedStderrLine, reporter?: RunReporter): void {
    line.logLines.forEach((logLine) => logger.debug(logLine));
    if (line.report) {
        reporter?.report(line.report);
    }
    if (line.fileLimit) {
        reporter?.fileLimit?.(line.fileLimit);
    }
}

/** Windows refuses a command line of 32 767 characters or more; the rest of ours is far below the difference. */
const MAX_FILE_ARGUMENTS_LENGTH = 24_000;

/**
 * The files of a run: as arguments, or on stdin (a JSON array) when they do
 * not fit in a command line, as after a checkout that changes hundreds.
 */
function fileListArguments(files: readonly string[]): { args: string[]; input?: string } {
    const length = files.reduce((total, file) => total + file.length + 3, 0);
    return length > MAX_FILE_ARGUMENTS_LENGTH
        ? { args: ['--files-from-stdin'], input: JSON.stringify(files) }
        : { args: [...files] };
}

/** The runs in progress: the window, or the whole host, can close before they end. */
const running = new Set<cp.ChildProcess>();

function stopRunning(): void {
    for (const child of running) {
        child.kill();
    }
}

/** Python does not notice that whoever asked is gone: it went on to the end of the project with every core. */
function endWithHost(child: cp.ChildProcess): void {
    if (running.size === 0) {
        process.on('exit', stopRunning);
    }
    running.add(child);
    const forget = () => {
        if (running.delete(child) && running.size === 0) {
            process.off('exit', stopRunning);
        }
    };
    child.once('close', forget);
    child.once('error', forget);
}

/**
 * Runs the Python backend for a session and returns the JSON it prints.
 */
export class ExecutePython {
    private venvManager: VenvManager;
    private context: ExtensionContextPaths;

    constructor(context: ExtensionContextPaths) {
        logger.debug('Initializing ExecutePython utility...');
        this.context = context;
        this.venvManager = new VenvManager(context);
    }

    public async executeXRFieldSchema(targetType: 'file' | 'directory'): Promise<PythonPayload> {
        logger.debug(() => `Loading XR field schema for ${targetType}`);
        return await this.executePythonScript('main.py', [
            '--mode', 'schema',
            '--type', targetType,
        ]);
    }

    /**
     * The backend's `functions` mode (#173, #178): each analysable file's
     * functions with their line range, complexity, lines of code and
     * parameters. A folder is walked recursively; a file is reported relative
     * to `projectRoot`. Rejects when the run fails.
     */
    public async executeFunctionMetrics(target: string, targetType: 'file' | 'directory', projectRoot: string): Promise<unknown> {
        const args = ['--mode', 'functions', '--type', targetType, '--target', target];
        args.push(...(targetType === 'directory' ? ['--deep'] : ['--project-root', projectRoot]));
        const result: unknown = await this.executePythonScript('main.py', args);
        const failure = scriptFailureOf(result);
        if (failure) {
            throw new Error(failure.error ?? 'The functions mode returned no result');
        }
        return result;
    }

    /**
     * #946: the functions mode on exactly these files (absolute, under
     * `target`), reported relative to `target`: the two versions of the files
     * a branch changed, written by core/metrics/fileVersionMeasure.
     */
    public async executeFunctionMetricsForFiles(target: string, files: readonly string[]): Promise<unknown> {
        const result: unknown = await this.executePythonScript('main.py', ['--mode', 'functions', '--type', 'directory', '--target', target, '--files', ...files]);
        const failure = scriptFailureOf(result);
        if (failure) {
            throw new Error(failure.error ?? 'The functions mode returned no result');
        }
        return result;
    }

    public async executeDependencyAnalysis(
        targetPath: string,
        targetType: 'file' | 'directory',
        deep: boolean,
        cachePath?: string,
        refreshRequestPath?: string,
        projectRoot?: string,
    ): Promise<PythonPayload> {
        const args = [
            '--mode', 'dependencies',
            '--type', targetType,
            '--target', targetPath,
        ];
        if (deep) {
            args.push('--deep');
        }
        if (cachePath) {
            args.push('--cache', cachePath);
        }
        if (refreshRequestPath) {
            args.push('--dependency-refresh', refreshRequestPath);
        }
        if (projectRoot) {
            args.push('--project-root', projectRoot);
        }
        return this.executePythonScript('main.py', args);
    }

    /**
     * Runs the Python analysis the session asks for
     *
     * @param session - The analysis session
     * @returns The JSON data of the analysis
     */
    public async executeAnalysis(
        session: UnifiedAnalysisSession,
        options: { silent?: boolean } = {},
    ): Promise<PythonPayload> {
        logger.debug(`Starting Python analysis execution...`);
        logger.debug(() => `Analysis mode: ${session.analysisMode}`);
        logger.debug(() => `Target type: ${session.targetType}`);
        logger.debug(() => `Target path: ${session.targetPath}`);

        const runAnalysis = async (progress: RunReporter): Promise<PythonPayload> => {
            progress.report({
                increment: 0,
                message: `Starting ${session.analysisMode} analysis...`,
            });

            try {
                if (session.analysisMode === 'VisualizeDOM' && session.targetType === 'file') {
                    return await this.executeHTMLDOMAnalysis(session, progress);
                }
                if (session.analysisMode === 'LivePanel' || session.analysisMode === 'XR') {
                    return await this.executeCodeAnalysis(session, progress);
                }
                throw new Error(`Unknown analysis combination: ${session.analysisMode} + ${session.targetType}`);
            } catch (error) {
                logger.error('Error during Python analysis:', error);
                progress.report({ increment: 0, message: 'Analysis failed' });
                throw error;
            }
        };

        if (options.silent) {
            return await runAnalysis({ report: () => {} });
        }

        const payload = await getHost().withProgress(
            { title: 'Code-XR Analysis', cancellable: false },
            (progress) => runAnalysis({ report: (value) => progress.report(value), fileLimit: tellFileLimit }),
        );
        if (session.targetType === 'directory' && Array.isArray(payload) && payload.length === 0) {
            tellNoSourceFiles(session);
        }
        return payload;
    }

    /** The metrics of a file or a directory, for a LivePanel or an XR scene. */
    private async executeCodeAnalysis(session: UnifiedAnalysisSession, progress: RunReporter): Promise<PythonPayload> {
        const xr = session.analysisMode === 'XR';
        const directory = session.targetType === 'directory';
        const args = ['--mode', xr ? 'xr' : 'livePanel', '--type', session.targetType, '--target', session.targetPath];
        if (directory) {
            logger.debug('Python coordinator will scan and filter directory contents internally');
            const kind = xr ? (session.isDeep ? 'deep XR' : 'XR directory') : 'directory';
            progress.report({ message: `Preparing ${kind} analysis...` });
            if (session.isDeep) {
                args.push('--deep');
            }
        }
        if (xr) {
            progress.report({ message: 'Starting XR analysis...' });
        }

        const result = await this.executePythonScript('main.py', args, progress);
        return xr
            ? this.recoverXRResult(result, session, progress)
            : this.finishAnalysis(result, directory ? 'Directory analysis' : 'File analysis', progress);
    }

    /**
     * Maps the outcome of an XR run to its payload, or throws the run's error.
     * A non-empty stdout without parseable JSON gets its own message: the
     * trimmed stdout was already tried as bare JSON by parsePythonOutput, and
     * JSON.parse accepts only whitespace that trim() removes, so nothing is
     * left to recover from it.
     */
    private recoverXRResult(
        result: unknown,
        session: UnifiedAnalysisSession,
        progress?: HostProgress,
    ): unknown {
        const failure = scriptFailureOf(result);
        if (failure?.success === false && failure.rawOutput && failure.error?.includes('JSON markers not found')) {
            logger.error('XR_ANALYSIS: Failed to parse rawOutput as JSON');
            logger.error('XR_ANALYSIS: Raw output content:', failure.rawOutput);
            throw new Error(`XR analysis failed: Unable to parse result - ${failure.error}`);
        }

        logger.debug(() => Array.isArray(result)
            ? `XR_ANALYSIS: ${result.length} XR function records for ${session.targetPath}`
            : `XR_ANALYSIS: Result is not an array, type: ${typeof result}`);
        return this.finishAnalysis(result, 'XR analysis', progress);
    }

    private async executeHTMLDOMAnalysis(
        session: UnifiedAnalysisSession,
        progress?: HostProgress,
    ): Promise<PythonPayload> {
        logger.debug(() => `Executing HTML DOM analysis for: ${session.targetPath}`);

        try {
            const args = [session.targetPath];

            logger.debug(() => `Executing HTML DOM analysis with args: ${args.join(' ')}`);
            progress?.report({ message: 'Parsing HTML DOM...' });

            const result = await this.executePythonScript('html/html_dom_parser.py', args, progress);
            // The DOM parser signals failure with an `error` field alone.
            return this.finishAnalysis(result, 'HTML DOM analysis', progress, domFailureOf);
        } catch (error) {
            logger.error('Error during HTML DOM analysis:', error);
            throw error;
        }
    }

    /**
     * The common tail of every progress-reporting analysis: a payload reports
     * "<label> completed!" and is returned; anything else throws
     * "<label> failed: <error>", or "Unknown error" when the outcome has none.
     */
    private finishAnalysis(
        result: unknown,
        label: string,
        progress?: HostProgress,
        failureOf: (result: unknown) => { error?: string } | undefined = scriptFailureOf,
    ): unknown {
        const failure = failureOf(result);
        if (!failure) {
            logger.debug(() => `${label} completed successfully`);
            progress?.report({ message: `${label} completed!` });
            return result;
        }

        logger.error(`${label} failed:`, result);
        throw new Error(`${label} failed: ${failure.error || 'Unknown error'}`);
    }

    public async executeFileReanalysis(filePaths: string[]): Promise<PythonPayload> {
        logger.debug(() => `Starting file re-analysis for ${filePaths.length} files`);

        try {
            const { args, input } = fileListArguments(filePaths);
            const result = await this.executePythonScript('summaryFiles/file_reanalysis_coordinator.py', args, undefined, input);

            if (result && Array.isArray(result)) {
                logger.debug(() => `File re-analysis completed successfully for ${result.length} files`);
                return result;
            } else if (result && result.success !== false) {
                logger.debug('File re-analysis completed successfully for single file');
                return [result];
            }

            logger.error('File re-analysis failed:', result);
            throw new Error(`File re-analysis failed: ${result?.error || 'Unknown error'}`);
        } catch (error) {
            logger.error('Error during file re-analysis:', error);
            throw error;
        }
    }

    private async executePythonScript(
        scriptName: string,
        args: string[],
        progress?: RunReporter,
        input?: string,
    ): Promise<PythonPayload> {
        logger.debug(() => `Executing Python script: ${scriptName}`);
        logger.debug(() => `Script arguments: ${args.join(' ')}`);
        logger.debug(() => `Target: ${args.includes('--target') ? args[args.indexOf('--target') + 1] : 'Multiple targets'}`);
        logger.debug(() => `Mode: ${args.includes('--mode') ? args[args.indexOf('--mode') + 1] : 'Unknown'}`);
        logger.debug(() => `Type: ${args.includes('--type') ? args[args.indexOf('--type') + 1] : 'Unknown'}`);

        try {
            const pythonExecutable = this.resolvePythonExecutable();
            const scriptPath = this.resolveScriptPath(scriptName);
            const outcome = await this.spawnAndCollect(pythonExecutable, [scriptPath, ...args], path.dirname(scriptPath), progress, input);
            return this.toScriptResult(outcome, scriptName);
        } catch (error) {
            logger.error('Error executing Python script:', error);
            throw error;
        }
    }

    /** The venv interpreter; throws when it is not configured or not on disk. */
    private resolvePythonExecutable(): string {
        const pythonExecutable = this.venvManager.getPythonExecutablePath();
        if (!pythonExecutable) {
            throw new Error('Python executable not found in virtual environment');
        }
        logger.debug(() => `Using Python executable: ${pythonExecutable}`);

        if (!fs.existsSync(pythonExecutable)) {
            throw new Error(`Python executable does not exist: ${pythonExecutable}`);
        }
        return pythonExecutable;
    }

    /**
     * The backend script to run: the shipped dist copy, or in
     * ExtensionMode.Development only the monorepo sources at <repo>/backend/src
     * (see backendScriptPath.ts). Throws, after logging what dist holds, when
     * neither exists.
     */
    private resolveScriptPath(scriptName: string): string {
        const extensionPath = this.context.extensionPath;
        const paths = hostPathsFromContext(this.context);
        const { distPath, developmentPath } = getBackendScriptCandidates(paths, scriptName);
        const scriptPath = resolveBackendScriptPath(paths, scriptName);

        if (scriptPath !== distPath) {
            logger.debug('Script not found in dist, trying src directory');
        }
        logger.debug(() => `Script path: ${scriptPath}`);

        if (fs.existsSync(scriptPath)) {
            return scriptPath;
        }

        logger.error('Python script not found in either location:');
        logger.error(`Dist path: ${distPath} (exists: ${fs.existsSync(distPath)})`);
        if (developmentPath !== undefined) {
            logger.error(`Src path: ${developmentPath} (exists: ${fs.existsSync(developmentPath)})`);
        }
        logger.error(`Extension path: ${extensionPath}`);

        try {
            for (const segments of [['dist', 'code_analysis'], ['dist', 'code_analysis', 'python']]) {
                const directory = path.join(extensionPath, ...segments);
                if (fs.existsSync(directory)) {
                    logger.error(`${segments.join('/')} contents: ${fs.readdirSync(directory).join(', ')}`);
                }
            }
        } catch (listError) {
            logger.error('Failed to list directory contents:', listError);
        }

        throw new Error(`Python script does not exist: ${scriptPath}`);
    }

    /**
     * Spawns the interpreter and collects both streams. Each stderr line is
     * classified as it arrives and may report progress. Resolves once, with
     * whichever comes first: a spawn error or the process closing.
     */
    private spawnAndCollect(
        executable: string,
        fullArgs: string[],
        cwd: string,
        progress?: RunReporter,
        input?: string,
    ): Promise<SpawnOutcome> {
        logger.debug(() => `Full command: ${executable} ${fullArgs.join(' ')}`);
        logger.debug(() => `Working directory: ${cwd}`);

        return new Promise((resolve) => {
            const childProcess = cp.spawn(executable, fullArgs, {
                cwd,
                // UTF-8 on every platform: a piped stdout on Windows otherwise
                // uses the ANSI code page, and the DOM backend crashed writing
                // `→` or any non-Latin text (LAUNCHER-15).
                env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONHASHSEED: '0', [EXCLUDED_FOLDERS_VARIABLE]: excludedFoldersValue() },
                stdio: ['pipe', 'pipe', 'pipe'],
            });

            logger.debug(() => `Process spawned with PID: ${childProcess.pid}`);
            endWithHost(childProcess);

            // A launch that is closed or times out kills its analysis instead
            // of leaving Python running for a page nobody will open (LAUNCHER-10).
            const launchSignal = currentLaunchSignal();
            const killOnAbort = () => {
                logger.debug(() => `Launch aborted: killing Python process ${childProcess.pid}`);
                childProcess.kill();
            };
            if (launchSignal?.aborted) {
                killOnAbort();
            } else {
                launchSignal?.addEventListener('abort', killOnAbort, { once: true });
                childProcess.on('close', () => launchSignal?.removeEventListener('abort', killOnAbort));
            }
            // Decode as a stream, so a multi-byte character split across two
            // chunks is not turned into U+FFFD.
            childProcess.stdout.setEncoding('utf8');
            childProcess.stderr.setEncoding('utf8');

            childProcess.on('error', (error: NodeJS.ErrnoException) => {
                logger.error('Failed to start Python process:', error);
                logger.error('Error details:', {
                    code: error.code,
                    errno: error.errno,
                    syscall: error.syscall,
                    path: error.path,
                });
                resolve({ kind: 'spawn-error', error });
            });

            // A process that ended before reading its input is reported by its exit code.
            childProcess.stdin.on('error', (error) => logger.debug('stdin closed early:', error));
            childProcess.stdin.end(input);

            let stdout = '';
            let stderr = '';
            const stderrLines = new StderrLines((line) => tellRunLine(line, progress));

            childProcess.stdout.on('data', (data) => {
                stdout += String(data);
                logger.debug(() => `stdout chunk received (${String(data).length} chars)`);
            });

            childProcess.stderr.on('data', (data) => {
                stderr += String(data);
                stderrLines.push(String(data));
            });

            childProcess.on('close', (code) => {
                stderrLines.end();
                resolve({ kind: 'closed', code, stdout, stderr });
            });
        });
    }

    /**
     * Maps a spawn outcome to what executePythonScript resolves: the parsed
     * payload, or a failure record (never a rejection).
     */
    private toScriptResult(outcome: SpawnOutcome, scriptName: string): unknown {
        if (outcome.kind === 'spawn-error') {
            return {
                success: false,
                error: `Failed to start Python process: ${outcome.error}`,
                rawOutput: '',
            };
        }

        const { code, stdout, stderr } = outcome;
        logger.debug(() => `Script ${scriptName} completed with exit code ${code} (stdout ${stdout.length} chars, stderr ${stderr.length} chars)`);

        if (code !== 0) {
            logger.error(`FAILED - Python script failed with exit code ${code}`);
            if (stderr.trim()) {
                logger.error(`Error output preview: ${stderr.substring(0, 200)}${stderr.length > 200 ? '...' : ''}`);
            }
            return {
                success: false,
                error: this.backendMessage(stdout) ?? `Python script failed with exit code ${code}`,
                stderr,
                stdout,
            };
        }

        try {
            const parsedResult = this.parsePythonOutput(stdout);
            logger.debug(() => Array.isArray(parsedResult)
                ? `Parsed Python result: array with ${parsedResult.length} items`
                : `Parsed Python result: ${typeof parsedResult}`);
            return parsedResult;
        } catch (parseError) {
            logger.warn('JSON markers not found or parse failed');
            return {
                success: false,
                error: parseError instanceof Error ? parseError.message : String(parseError),
                rawOutput: stdout,
            };
        }
    }

    /** What the backend printed about its own failure: `{error: true, message}`, or the text in `error`. */
    private backendMessage(stdout: string): string | undefined {
        try {
            const { error, message } = this.parsePythonOutput(stdout) as { error?: unknown; message?: unknown };
            return [message, error].find((text): text is string => typeof text === 'string' && text !== '');
        } catch {
            return undefined;
        }
    }

    private parsePythonOutput(stdoutData: string): any {
        const jsonStartMarker = '=== JSON_START ===';
        const jsonEndMarker = '=== JSON_END ===';
        const startIndex = stdoutData.indexOf(jsonStartMarker);
        const endIndex = stdoutData.indexOf(jsonEndMarker);

        if (startIndex >= 0 && endIndex >= 0) {
            const jsonContent = stdoutData.substring(startIndex + jsonStartMarker.length, endIndex).trim();
            return JSON.parse(jsonContent);
        }

        const trimmedOutput = stdoutData.trim();
        if (!trimmedOutput) {
            throw new Error('JSON markers not found in Python output');
        }

        try {
            return JSON.parse(trimmedOutput);
        } catch {
            throw new Error('JSON markers not found in Python output');
        }
    }
}
