/**
 * What each command of a shell line does to files: which operands are paths,
 * which it writes, creates, removes, moves or brings back. Pure.
 */
import { type FileEffects, type Into, LineEffects, type LineOp, noEffects, type TreeOp } from './shellFileEffects';
import { joinPath, namedInFolder, pathsFrom, under } from './shellFolders';
import { simpleCommands, type SimpleCommand } from './shellWords';
import { separateTestLogs } from './testCommands';

export function looksLikePath(word: string): boolean {
    if (!word || word.startsWith('-') || word.includes('$') || word.includes('*')) {
        return false;
    }
    if (/^\d+(,\d+)?p?$/.test(word)) { return false; }
    return /[./\\]/.test(word) && /[A-Za-z0-9_]/.test(word) && !/^[a-z]+:\/\//i.test(word);
}

/** git's own options that take the next word (`git -c user.name=x rm a.ts`). */
const GIT_VALUE_OPTIONS = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

interface NamedCommand {
    name: string;
    args: string[];
    /** The folder its paths start from (`git -C apps/x rm a.ts`), or empty. */
    dir: string;
}

/** PowerShell lists (`Remove-Item a.ts, b.ts`), as operands of their own; a value (`-Value "x,y.z"`) is text. */
function withoutCommas(args: string[]): string[] {
    return args.flatMap((word, i) => (i > 0 && VALUE_PARAMETERS.test(args[i - 1]) ? [word] : word.split(',').filter(Boolean)));
}

/** The command name, with `git rm` / `git mv` / `git grep` folded into one word. */
export function commandName(words: string[]): NamedCommand {
    const name = words[0].replace(/^.*[/\\]/, '').toLowerCase().replace(/\.exe$/, '');
    if (name === 'git') { return gitCommand(words.slice(1)); }
    return { name, args: /^[a-z]+-[a-z]+$/.test(name) ? withoutCommas(words.slice(1)) : words.slice(1), dir: '' };
}

function gitCommand(args: string[]): NamedCommand {
    let dir = '';
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-C') { dir = under(dir, args[i + 1] ?? '.'); }
        i += args[i] === '-C' || GIT_VALUE_OPTIONS.has(args[i]) ? 2 : 1;
    }
    const folded = ['grep', 'rm', 'mv', 'checkout', 'restore'].includes(args[i]);
    return { name: folded ? `git-${args[i]}` : 'git', args: folded ? args.slice(i + 1) : args.slice(i), dir };
}

/** The files a sed or an awk works on: its script (`/a.b/d`, `{print}`) is the first operand unless `-e` / `-f` gave it. */
export function withoutScript(name: string, operands: string[], args: string[]): string[] {
    if (name !== 'sed' && name !== 'awk') { return operands; }
    const given = args.filter((_, i) => i > 0 && ['-e', '--expression', '-f', '--file'].includes(args[i - 1]));
    if (given.length > 0) { return operands.filter((word) => !given.includes(word)); }
    // A script with a variable or a glob in it (`$d`, `{print $1}`) is no operand already.
    const script = args.find((word, i) => word && !word.startsWith('-') && !(name === 'awk' && /^-[Fv]$/.test(args[i - 1] ?? '')));
    return operands.filter((word) => word !== script);
}

export function baseName(path: string): string {
    return path.replace(/[/\\]+$/, '').replace(/^.*[/\\]/, '');
}

/** PowerShell parameters whose value is not a file (`Set-Content a.ts -Value "x.y"`). */
const VALUE_PARAMETERS = /^-(value|encoding|itemtype|type|filter|include|exclude|erroraction|pattern|width|inputobject|totalcount|head|tail)$/i;

/** What a `Set-Content` writes to: its `-Path`, or what it is given first; the next one is the text. */
function powershellTarget(args: string[]): string[] {
    const named = args.findIndex((word) => /^-(path|literalpath|filepath)$/i.test(word));
    if (named >= 0) { return args.slice(named + 1, named + 2); }
    return args.filter((word, i) => word && !word.startsWith('-') && !VALUE_PARAMETERS.test(args[i - 1] ?? '')).slice(0, 1);
}

/** Plain operands: no flags, no variables, no globs (a glob names no file we can know). */
export function operandsOf(args: string[]): string[] {
    return args.filter((word, i) => word && !word.startsWith('-') && !word.includes('$') && !word.includes('*')
        && !(i > 0 && VALUE_PARAMETERS.test(args[i - 1])));
}

/** The operands and the patterns among them (`rm -rf src/*`), which only who knows the files can tell. */
function withPatterns(args: string[]): string[] {
    return operandsOf(args.map((word) => (word.startsWith('-') ? word : word.replace(/\*/g, PATTERN)))).map((word) => word.replaceAll(PATTERN, '*'));
}

const PATTERN = '\u0002';

interface Destinations { sources: string[]; targets: string[]; to: string; into: Into }

/** The folder of `-t dir`, `--target-directory dir` or `--target-directory=dir`. */
function targetOption(args: string[]): string | undefined {
    const flag = args.findIndex((word) => /^(-t|--target-directory(=.*)?)$/.test(word));
    return flag < 0 ? undefined : args[flag].split('=')[1] ?? args[flag + 1];
}

/** `mv a b` / `cp a b` / `mv a b dir` / `mv -t dir a b`: the destination of each source. */
function destinations(all: string[], args: string[]): Destinations | null {
    const folder = targetOption(args);
    const operands = folder === undefined ? all : [...all.filter((word) => word !== folder), folder];
    if (operands.length < 2) { return null; }
    const to = operands[operands.length - 1];
    const sources = operands.slice(0, -1);
    const isFolder = folder !== undefined || sources.length > 1 || sources[0].includes('*') || /(^|[/\\])\.\.?$/.test(to);
    const into = isFolder ? 'folder' : /[/\\]$/.test(to) ? 'slash' : 'maybe';
    const targets = into !== 'maybe' || !baseName(to).includes('.') ? sources.map((source) => joinPath(to, baseName(source))) : [to];
    return { sources, targets, to, into };
}

/** `Rename-Item src\\a.ts b.ts`: the new name is in the same folder. */
function renamed([path, name]: string[]): Destinations | null {
    if (path === undefined || name === undefined) { return null; }
    const to = /[/\\]/.test(name) ? name : path.slice(0, path.length - baseName(path).length) + name;
    return { sources: [path], targets: [to], to, into: 'maybe' };
}

/** The files a command's output goes to (`/dev/null` and `nul` are no files). */
export function outputFiles(outputs: string[]): string[] {
    return outputs.filter((target) => looksLikePath(target) && !/^\/dev\//.test(target) && baseName(target).toLowerCase() !== 'nul');
}

/** The ones that take a whole folder with them only when told to. */
const REMOVE_FOLDER_COMMANDS = new Set(['rmdir', 'rd']);
const FOLDER_COMMANDS = new Set(['mkdir', 'md']);
const RENAME_COMMANDS = new Set(['rename-item', 'rni', 'ren']);
const REMOVE_COMMANDS = new Set(['rm', 'git-rm', 'del', 'erase', 'remove-item', 'ri', 'unlink']);
const MOVE_COMMANDS = new Set(['mv', 'git-mv', 'move', 'move-item', 'mi', 'rename']);
const COPY_COMMANDS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy']);
const CREATE_COMMANDS = new Set(['touch', 'new-item', 'ni']);
const WRITE_COMMANDS = new Set(['tee', 'truncate']);
/** Their second operand is the text. */
const POWERSHELL_WRITE_COMMANDS = new Set(['set-content', 'add-content', 'out-file', 'sc', 'ac']);

/** Commands that fail without their input. `ls`, `cat` or `git log` may only ask whether a file is there. */
const NEEDY_COMMANDS = new Set(['sed', 'awk', 'jq', 'yq', 'sort', 'perl']);
/** `head -5 a.ts > b.ts`; `ls a.ts > /dev/null` only asks. */
function readsIntoFile(name: string, outputs: string[]): boolean {
    return !TALKING_COMMANDS.has(name) && outputFiles(outputs).length > 0;
}

/** What they are given is text, and not what they read into their output (`grep -v x a.ts > b.ts`). */
const TALKING_COMMANDS = new Set(['echo', 'printf', 'write-output', 'write-host']);

/**
 * What one simple command did to files. Every command that changes the tree
 * must be listed here (see docs/agent-flow/timeline.md): a change the
 * classifier misses is a change the timeline cannot replay.
 */
function effectsOf(command: SimpleCommand): FileEffects {
    const own = noEffects();
    if (command.words.length > 0) {
        const { name, args, dir } = commandName(command.words);
        const operands = operandsOf(args);
        const changes = FILE_EFFECTS.find((entry) => entry.names.has(name));
        changes?.apply(operands, args, own);
        if (NEEDY_COMMANDS.has(name) || !changes && readsIntoFile(name, command.outputs)) { own.needed.push(...withoutScript(name, operands, args).filter(looksLikePath)); }
        own.tree = treeOps(command, dir, own);
        own.staged = ['git-rm', 'git-mv'].includes(name) || name === 'git' && ['add', 'commit'].includes(args[0]);
        own.fromCommit = ['git-checkout', 'git-restore'].includes(name) && namesCommit(args);
        const seen = (paths: string[]) => pathsFrom(command.dir, paths.map((path) => under(dir, path)));
        for (const list of ['written', 'created', 'deleted', 'restored', 'cleared', 'needed'] as const) { own[list] = seen(own[list]); }
    }
    const outputs = outputFiles(command.outputs);
    own.written.unshift(...outputs);
    own.tree.push(...outputs.map((path): TreeOp => ({ op: 'write', path })));
    return own;
}

const EVERYTHING = /^(-A|--all|-u|--update|-[a-z]*a[a-z]*)$/;

/** What a git command tells Git of: `git add src`, `git rm a.ts`, `git commit -am x`, `git reset a.ts`. */
function toldGit(words: string[], own: FileEffects): TreeOp[] {
    const { name, args } = commandName(words);
    const ops = (op: 'stage' | 'unstage' | 'commit', paths: string[]): TreeOp[] => paths.map((path) => ({ op, path }));
    if (name === 'git-rm' || name === 'git-mv') { return ops('stage', own.tree.flatMap((op) => (op.op === 'move' ? [op.path, op.to] : [op.path]))); }
    if (name === 'git-restore') { return restoresFiles(args) ? [] : ops('unstage', operandsOf(args)); }
    return name === 'git' ? GIT_TELLS.get(args[0])?.(args.slice(1)).flatMap(([op, paths]) => ops(op, paths)) ?? [] : [];
}

const GIT_TELLS = new Map<string, (args: string[]) => Array<['stage' | 'unstage' | 'commit', string[]]>>([
    ['add', (args) => [['stage', args.some((word) => EVERYTHING.test(word)) ? [''] : operandsOf(args)]]],
    ['commit', (args) => [['stage', args.some((word) => EVERYTHING.test(word)) ? [''] : []], ['commit', ['']]]],
    ['reset', (args) => {
        const paths = operandsOf(args).filter((word) => word !== 'HEAD');
        // `--hard`, `--soft HEAD~1`: more than what Git was told.
        if (args.some((word) => /^--(hard|soft|merge|keep)$|^HEAD./.test(word))) { return []; }
        return [['unstage', paths.length > 0 ? paths : ['']]];
    }],
]);

/** The paths of a command as they are seen from where the line starts; none when its folder is not known. */
function treeOps(command: SimpleCommand, dir: string, own: FileEffects): TreeOp[] {
    const seen = (path: string): string | undefined => pathsFrom(command.dir, [under(dir, path)])[0];
    const from = own.restored.length > 0 ? restoredFrom(commandName(command.words).args) : 'index';
    const listed: TreeOp[] = [
        ...own.tree,
        ...own.written.map((path): TreeOp => ({ op: 'write', path })),
        ...own.restored.map((path): TreeOp => ({ op: 'restore', path, from })),
    ];
    listed.push(...toldGit(command.words, own));
    return listed.flatMap((op): TreeOp[] => {
        const path = op.path === '' ? '' : seen(op.path);
        const to = 'to' in op ? seen(op.to) : '';
        return path === undefined || to === undefined ? [] : [{ ...op, path, ...('to' in op ? { to } : {}) } as TreeOp];
    });
}

/** A `mv` or a `cp`: for the line alone, only what reads as a file; the tree gets it all. */
function transfer(op: 'move' | 'copy', found: Destinations | null, effects: FileEffects): void {
    found?.sources.forEach((source, i) => {
        const sure = looksLikePath(source);
        effects.tree.push({ op, path: source, to: found.to, into: /[/\\]\.$/.test(source) ? 'contents' : found.into, sure });
        if (!sure) { return; }
        effects.created.push(found.targets[i]);
        effects.needed.push(source);
        if (op === 'move') { effects.deleted.push(source); }
    });
}

function remove(operands: string[], args: string[], effects: FileEffects): void {
    // `git rm --cached` only untracks: the file stays on disk.
    if (args.includes('--cached')) { return; }
    effects.tree.push(...operands.map((path): TreeOp => ({ op: 'remove', path, sure: looksLikePath(path) })));
    effects.deleted.push(...operands.filter(looksLikePath));
    effects.cleared.push(...operands.filter((word) => !word.includes('*')));
    // `rm -f` says nothing of a file that is not there.
    if (!args.some((word) => /^-\w*f/i.test(word))) { effects.needed.push(...operands.filter(looksLikePath)); }
}

/** `New-Item -ItemType Directory src` makes a folder. */
function create(operands: string[], args: string[], effects: FileEffects): void {
    const named = namedInFolder(operands, args);
    const isFolder = args.some((word, i) => /^directory$/i.test(word) && /^-(itemtype|type)$/i.test(args[i - 1] ?? ''));
    effects.tree.push(...named.filter((path) => isFolder || looksLikePath(path)).map((path): TreeOp => ({ op: isFolder ? 'folder' : 'create', path })));
    if (!isFolder) { effects.created.push(...named.filter(looksLikePath)); }
}

/** Each command family and what it does to its operands. */
const FILE_EFFECTS: Array<{ names: Set<string>; apply: (operands: string[], args: string[], effects: FileEffects) => void }> = [
    { names: REMOVE_COMMANDS, apply: (_operands, args, effects) => remove(withPatterns(args), args, effects) },
    {
        names: REMOVE_FOLDER_COMMANDS,
        apply: (operands, args, effects) => {
            if (args.some((word) => /^(-r|\/s$)/i.test(word))) { remove(operands.filter((word) => !/^\/[a-z]$/i.test(word)), args, effects); }
        },
    },
    { names: MOVE_COMMANDS, apply: (_operands, args, effects) => transfer('move', destinations(withPatterns(args), args), effects) },
    { names: RENAME_COMMANDS, apply: (operands, _args, effects) => transfer('move', renamed(operands), effects) },
    { names: COPY_COMMANDS, apply: (_operands, args, effects) => transfer('copy', destinations(withPatterns(args), args), effects) },
    { names: CREATE_COMMANDS, apply: create },
    { names: FOLDER_COMMANDS, apply: (operands, _args, effects) => { effects.tree.push(...operands.map((path): TreeOp => ({ op: 'folder', path }))); } },
    { names: WRITE_COMMANDS, apply: (operands, _args, effects) => { effects.written.push(...operands.filter(looksLikePath)); } },
    { names: POWERSHELL_WRITE_COMMANDS, apply: (_operands, args, effects) => { effects.written.push(...powershellTarget(args).filter(looksLikePath)); } },
    { names: new Set(['git-checkout', 'git-restore']), apply: (operands, args, effects) => { if (restoresFiles(args)) { effects.restored.push(...operands); } } },
    { names: new Set(['sed']), apply: (operands, args, effects) => { effects.written.push(...sedInPlaceFiles(operands, args)); } },
];

/** `git checkout -b name` makes a branch, and `git restore --staged` leaves the files as they are. */
function restoresFiles(args: string[]): boolean {
    const staged = args.some((word) => /^(--staged|-S|-SW|-WS)$/.test(word));
    return !args.some((word) => /^(-b|-B|--orphan)$/.test(word)) && (!staged || args.some((word) => /^(--worktree|-W|-SW|-WS)$/.test(word)));
}

/** `git checkout HEAD -- src`: from a commit, what was staged as removed comes back too. */
function namesCommit(args: string[]): boolean {
    const [first = ''] = args.filter((word) => word !== '-f' && word !== '-q');
    return args.indexOf('--') > 0 && !first.startsWith('-') || args.length > 1 && /^(HEAD|[0-9a-f]{7,40}$)/.test(first) || args.some((word) => /^(-s|--source|--staged$|-S|-WS$)/.test(word));
}

/** Which files a restore gives: those of the last commit, those of an older one, or those Git was last told. */
function restoredFrom(args: string[]): 'index' | 'head' | 'commit' {
    if (!namesCommit(args)) { return 'index'; }
    const option = args.findIndex((word) => /^(-s|--source)/.test(word));
    const source = option < 0 ? undefined : args[option].split('=')[1] ?? args[option + 1];
    const staged = args.some((word) => /^(--staged|-S|-SW|-WS)$/.test(word));
    return (source ?? (staged ? 'HEAD' : operandsOf(args)[0])) === 'HEAD' ? 'head' : 'commit';
}

/** `sed -i 's/a/b/' file...` */
function sedInPlaceFiles(operands: string[], args: string[]): string[] {
    if (!args.some((a) => /^-i/.test(a) || a === '--in-place')) { return []; }
    return withoutScript('sed', operands, args).filter(looksLikePath);
}

/** What the commands of a line did, one after the other. */
export function lineEffects(commands: SimpleCommand[]): LineEffects {
    const effects = new LineEffects();
    for (const part of commands) { effects.add(effectsOf(part)); }
    return effects;
}

const TREE_COMMANDS = new Set([
    ...REMOVE_COMMANDS, ...REMOVE_FOLDER_COMMANDS, ...MOVE_COMMANDS, ...RENAME_COMMANDS, ...COPY_COMMANDS, ...FOLDER_COMMANDS, 'new-item', 'ni', 'git',
].filter((name) => !name.startsWith('git-')));

/** Commands that nearly never are the one that failed in a line. */
const QUIET_COMMANDS = new Set(['cd', 'pushd', 'popd', 'echo', 'export', 'set', 'pwd', 'true', 'sleep', undefined]);

/** What a line does to the tree, in order; null for the most, which have no command that moves, removes or brings back. */
export function treeOpsOf(command: string | undefined): LineOp[] | null {
    if (!command || !(command.toLowerCase().match(/[a-z]+(-[a-z]+)?/g) ?? []).some((word) => TREE_COMMANDS.has(word))) { return null; }
    let chained = false;
    let mayFail = false;
    const ops = separateTestLogs(simpleCommands(command)).commands.flatMap((part): LineOp[] => {
        const { tree } = effectsOf(part);
        chained = part.needsPrevious === true && (chained || mayFail);
        mayFail = tree.length === 0 && !QUIET_COMMANDS.has(part.words[0]);
        return chained ? tree.map((op) => ({ ...op, chained })) : tree;
    });
    return ops.some(({ op }) => op !== 'write' && op !== 'create') ? ops : null;
}
