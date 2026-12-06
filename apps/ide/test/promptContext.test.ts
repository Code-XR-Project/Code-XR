import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    base64ByteLength, checkPromptImage, cleanTerminalOutput, CONTEXT_BUDGET_CHARS, contextMentionLabel, contextMentionSuggestions, findContextMentions,
    fitContextBlocks, formatProblems, isImageThumbnail, MAX_PROMPT_IMAGE_BYTES, metricsFileQuery, parseContextMention,
} from '@codexr/core/agent-prompts/contextMentions';
import {
    BUILTIN_PROMPTS, EMPTY_PLACEHOLDER, expandPrompt, matchPromptCommand, mergePromptLibrary, parseFrontMatter, parsePromptFile, placeholdersOf,
} from '@codexr/core/agent-prompts/promptLibrary';
import { buildPromptBlocks } from '../src/main/agentSessions/acpMapping.ts';
import { expandLibraryCommand, gitDiff, ideContextSources, readPromptLibrary, resolveContext, type ContextSources } from '../src/main/agentSessions/promptContext.ts';
import type { GitRunner } from '../src/main/git/gitRunner.ts';
import { capSnapshot, imageRejection, mergeSlashCommands, promptAttachmentsFor, thumbnailSize, type ComposerSnapshots } from '../src/renderer/agentFirst/chatModel.ts';
import type { PromptCommandView } from '../src/shared/agentSession.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-prompt-context-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

describe('context mentions (#522, core)', () => {
    it('parses the five mentions and refuses anything else', () => {
        assert.deepEqual(parseContextMention('@hotspots'), { kind: 'hotspots' });
        assert.deepEqual(parseContextMention('Problems'), { kind: 'problems' });
        assert.deepEqual(parseContextMention('@metrics:src\\app.ts'), { kind: 'metrics', argument: 'src/app.ts' });
        assert.deepEqual(parseContextMention('@metrics:./src/a.ts'), { kind: 'metrics', argument: 'src/a.ts' });
        for (const bad of ['@metrics', '@metrics:', '@metrics:../x.ts', '@metrics:/etc/passwd', '@metrics:C:\\x.ts', '@diff:x', '@src/a.ts', '@selection']) {
            assert.equal(parseContextMention(bad), null, bad);
        }
        assert.equal(contextMentionLabel({ kind: 'metrics', argument: 'a.ts' }), '@metrics:a.ts');
    });

    it('finds mentions typed in a message, once each, never inside a word', () => {
        const found = findContextMentions('Look at @hotspots and @diff, then\n@metrics:src/a.ts and @hotspots again; mail@diff is not one');
        assert.deepEqual(found.map(contextMentionLabel), ['@hotspots', '@diff', '@metrics:src/a.ts']);
        assert.deepEqual(findContextMentions('(see @metrics:src/a.ts.)').map(contextMentionLabel), ['@metrics:src/a.ts']);
        assert.deepEqual(findContextMentions('@hotspots @terminal @hotspots').map(contextMentionLabel), ['@hotspots', '@terminal']);
        assert.deepEqual(findContextMentions('mail@diff x@hotspots'), []);
    });

    it('offers the kinds that match what was typed, and files after metrics:', () => {
        assert.deepEqual(contextMentionSuggestions(''), ['hotspots', 'problems', 'diff', 'terminal', 'metrics']);
        assert.deepEqual(contextMentionSuggestions('M'), ['metrics']);
        assert.deepEqual(contextMentionSuggestions('metrics:src'), []);
        assert.equal(metricsFileQuery('metrics:src/a'), 'src/a');
        assert.equal(metricsFileQuery('met'), null);
    });

    it('keeps every block within the budget, cutting the one that overflows and naming those left out', () => {
        const blocks = fitContextBlocks([
            { label: '@diff', body: 'd'.repeat(600) },
            { label: '@terminal', body: 't'.repeat(2000) },
            { label: '@problems', body: 'p'.repeat(100) },
        ], 1500);
        assert.equal(blocks.length, 3);
        assert.match(blocks[0]?.text ?? '', /^<context source="@diff">\nd{600}\n<\/context>$/);
        assert.match(blocks[1]?.text ?? '', /truncated to fit/);
        assert.match(blocks[2]?.text ?? '', /left out/);
        assert.ok(blocks.slice(0, 2).reduce((sum, block) => sum + block.text.length, 0) <= 1500);
        assert.equal(CONTEXT_BUDGET_CHARS, 120_000);
    });

    it('formats problems errors first and cleans terminal output', () => {
        const text = formatProblems([
            { path: 'b.ts', severity: 'warning', message: 'unused  x', startLine: 3, startColumn: 1, source: 'ts', code: '6133' },
            { path: 'a.ts', severity: 'error', message: 'type error', startLine: 9, source: 'ts' },
        ]);
        assert.equal(text, '2 problems (1 errors, 1 warnings, 0 infos):\nerror a.ts:9 type error [ts]\nwarning b.ts:3:1 unused x [ts 6133]');
        assert.equal(formatProblems([]), 'No problems are reported.');
        assert.equal(cleanTerminalOutput('\u001b[32mok\u001b[0m\r\nprogress 10%\rprogress 100%\n\n'), 'ok\nprogress 100%');
        assert.equal(cleanTerminalOutput('a\nb\nc', 2), 'b\nc');
        assert.equal(cleanTerminalOutput(''), 'The terminal is empty.');
    });

    it('checks images: type, base64 and the 5 MB cap; thumbnails must be small data URLs', () => {
        assert.equal(checkPromptImage('image/png', 'iVBORw0KGgo='), null);
        assert.equal(checkPromptImage('image/svg+xml', 'AAAA'), 'type');
        assert.equal(checkPromptImage('image/png', 'not base64!'), 'data');
        assert.equal(base64ByteLength('AAAA'), 3);
        assert.equal(base64ByteLength('AA=='), 1);
        const big = 'A'.repeat(Math.ceil((MAX_PROMPT_IMAGE_BYTES + 3) / 3) * 4);
        assert.equal(checkPromptImage('image/jpeg', big), 'size');
        assert.ok(isImageThumbnail('data:image/jpeg;base64,AAAA'));
        assert.ok(!isImageThumbnail('data:image/svg+xml;base64,AAAA'));
        assert.ok(!isImageThumbnail('https://example.com/a.png'));
        assert.ok(!isImageThumbnail(`data:image/png;base64,${'A'.repeat(60_000)}`));
    });
});

describe('prompt library (#528, core)', () => {
    it('parses front-matter with quotes and CRLF, and placeholders in order', () => {
        const parsed = parseFrontMatter('---\r\nname: "review"\r\ndescription: Review it\r\n---\r\nBody {{diff}}\r\n');
        assert.deepEqual(parsed.data, { name: 'review', description: 'Review it' });
        assert.equal(parsed.body, 'Body {{diff}}\n');
        assert.deepEqual(parseFrontMatter('no front matter').data, {});
        assert.deepEqual(placeholdersOf('{{ file }} {{diff}} {{unknown}} {{FILE}} {{hotspots}}'), ['file', 'diff', 'hotspots']);
    });

    it('takes the command name from the front-matter or the file name, and refuses invalid ones', () => {
        const fromMatter = parsePromptFile('.codexr/prompts/x.md', '---\nname: /tidy\ndescription: Tidy up\n---\nTidy {{selection}}');
        assert.equal(fromMatter?.name, 'tidy');
        assert.equal(fromMatter?.description, 'Tidy up');
        assert.deepEqual(fromMatter?.placeholders, ['selection']);
        const fromFile = parsePromptFile('.codexr\\prompts\\Explain-This.md', '# Explain the file\n\n{{file}}');
        assert.equal(fromFile?.name, 'Explain-This');
        assert.equal(fromFile?.description, 'Explain the file');
        assert.equal(fromFile?.file, '.codexr/prompts/Explain-This.md');
        assert.equal(parsePromptFile('a.md', '---\nname: has space\n---\nx'), null);
        assert.equal(parsePromptFile('a.md', '---\nname: ok\n---\n   '), null);
    });

    it('ships the two built-in prompts, which a project prompt of the same name replaces', () => {
        assert.deepEqual(BUILTIN_PROMPTS.map((prompt) => prompt.name), ['xr-review-turn', 'xr-refactor-hotspot']);
        assert.deepEqual(BUILTIN_PROMPTS[0]?.placeholders, ['diff', 'hotspots']);
        const own = parsePromptFile('.codexr/prompts/xr-review-turn.md', 'Mine');
        const merged = mergePromptLibrary(own ? [own] : []);
        assert.equal(merged.length, 2);
        assert.equal(merged.find((prompt) => prompt.name === 'xr-review-turn')?.source, 'project');
    });

    it('matches a command at the start of the message, never shadowing the agent\'s own', () => {
        const prompts = mergePromptLibrary([]);
        assert.equal(matchPromptCommand('/xr-refactor-hotspot', prompts)?.prompt.name, 'xr-refactor-hotspot');
        assert.equal(matchPromptCommand('/XR-Review-Turn  keep it short ', prompts)?.input, 'keep it short');
        assert.equal(matchPromptCommand('please /xr-review-turn', prompts), null);
        assert.equal(matchPromptCommand('/xr-review-turn', prompts, ['xr-review-turn']), null);
        assert.equal(matchPromptCommand('/unknown', prompts), null);
    });

    it('expands placeholders literally, notes the missing ones and appends the input', () => {
        const text = expandPrompt({ body: 'A {{diff}} B {{selection}} C {{other}}' }, { diff: 'has {{selection}}' }, 'extra');
        assert.equal(text, `A has {{selection}} B ${EMPTY_PLACEHOLDER.selection} C {{other}}\n\nextra`);
    });
});

/** A fake analysis and git: what `ideContextSources` reads. */
function fakeSources(): { sources: ContextSources; calls: string[] } {
    const calls: string[] = [];
    return {
        calls,
        sources: {
            hotspots: (root) => {
                calls.push(`hotspots ${root}`);
                return Promise.resolve('1. src/b.ts: maxComplexity=27');
            },
            metrics: (root, file) => {
                calls.push(`metrics ${root} ${file}`);
                return Promise.resolve(`${file}: codeLines=10`);
            },
            diff: (workRoot) => {
                calls.push(`diff ${workRoot}`);
                return Promise.reject(new Error('The project is not a Git repository, so it has no diff.'));
            },
        },
    };
}

const ROOTS = { root: '/project', workRoot: '/worktree' };

describe('context resolvers (#522, main)', () => {
    it('resolves analysis mentions on the project and the diff in the agent\'s folder; failures become a note', async () => {
        const { sources, calls } = fakeSources();
        assert.deepEqual(await resolveContext({ context: 'hotspots' }, ROOTS, sources), { label: '@hotspots', body: '1. src/b.ts: maxComplexity=27' });
        assert.deepEqual(await resolveContext({ context: 'metrics', path: 'src/a.ts' }, ROOTS, sources), { label: '@metrics:src/a.ts', body: 'src/a.ts: codeLines=10' });
        const diff = await resolveContext({ context: 'diff' }, ROOTS, sources);
        assert.match(diff.body, /^\(unavailable: The project is not a Git repository/);
        assert.deepEqual(calls, ['hotspots /project', 'metrics /project src/a.ts', 'diff /worktree']);
        assert.equal((await resolveContext({ context: 'terminal', text: '\u001b[1mbuild ok\u001b[0m' }, ROOTS, sources)).body, 'build ok');
        assert.equal((await resolveContext({ context: 'problems', text: '' }, ROOTS, sources)).body, 'No problems are reported.');
        assert.match((await resolveContext({ context: 'hotspots' }, ROOTS, undefined)).body, /unavailable/);
    });

    it('reads hotspots and metrics from the window\'s analysis folder, and says when none is open', async () => {
        const dir = path.join(base, 'analysis');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify([
            { relativePath: 'src/a.ts', language: 'TypeScript', maxComplexity: 3, codeLines: 40 },
            { relativePath: 'src\\b.ts', language: 'TypeScript', maxComplexity: 27, codeLines: 120 },
        ]));
        const git: GitRunner = () => Promise.reject(new Error('no git'));
        const sources = ideContextSources((root) => (root === '/project' ? dir : null), git);
        assert.match(await sources.hotspots('/project'), /^Top 2 files by maxComplexity:\n1\. src\/b\.ts: maxComplexity=27/);
        assert.match(await sources.metrics('/project', 'src/a.ts'), /^src\/a\.ts \(TypeScript\): .*codeLines=40/);
        await assert.rejects(sources.hotspots('/elsewhere'), /No Code-XR analysis is open/);
    });

    it('diffs against HEAD, falls back to the index without commits, and lists untracked files', async () => {
        const seen: string[][] = [];
        const git: GitRunner = (_cwd, args) => {
            seen.push([...args]);
            if (args.includes('HEAD')) {
                return Promise.reject(new Error('bad revision HEAD'));
            }
            if (args[0] === 'ls-files') {
                return Promise.resolve({ stdout: 'new.ts\r\n', stderr: '', exitCode: 0 });
            }
            return Promise.resolve({ stdout: 'diff --git a/a.ts b/a.ts\n+x\n', stderr: '', exitCode: 0 });
        };
        assert.equal(await gitDiff(git, '/p'), 'diff --git a/a.ts b/a.ts\n+x\n\nUntracked files:\n  new.ts');
        assert.ok(seen.some((args) => args.includes('--cached')));
        const clean: GitRunner = () => Promise.resolve({ stdout: '', stderr: '', exitCode: 0 });
        assert.equal(await gitDiff(clean, '/p'), 'No uncommitted changes.');
    });

    it('never answers the staged changes alone when diffing against HEAD fails (#537)', async () => {
        const seen: string[][] = [];
        const git: GitRunner = (_cwd, args) => {
            seen.push([...args]);
            if (args[0] === 'diff' && args.includes('HEAD')) {
                return Promise.reject(new Error('stdout maxBuffer length exceeded'));
            }
            return Promise.resolve({ stdout: args[0] === 'diff' ? 'diff --git a/staged.ts b/staged.ts\n' : 'abc\n', stderr: '', exitCode: 0 });
        };
        await assert.rejects(gitDiff(git, '/p'), /maxBuffer/);
        assert.equal(seen.some((args) => args.includes('--cached')), false);
    });
});

describe('prompt library in the main process (#528)', () => {
    it('reads .codexr/prompts/*.md, skipping invalid files, merged with the built-ins', async () => {
        const root = path.join(base, 'library');
        const dir = path.join(root, '.codexr', 'prompts');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'tidy.md'), '---\nname: tidy\ndescription: Tidy the selection\n---\nTidy this:\n{{selection}}\n');
        fs.writeFileSync(path.join(dir, 'bad.md'), '---\nname: not valid!\n---\nx');
        fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');
        const prompts = await readPromptLibrary(root);
        assert.deepEqual(prompts.map((prompt) => `${prompt.name}:${prompt.source}`), ['tidy:project', 'xr-refactor-hotspot:builtin', 'xr-review-turn:builtin']);
        assert.deepEqual((await readPromptLibrary(path.join(base, 'no-such-folder'))).map((prompt) => prompt.name), ['xr-refactor-hotspot', 'xr-review-turn']);
    });

    it('expands a command with live values from the resolvers and the window\'s snapshots', async () => {
        const { sources } = fakeSources();
        const prompts = mergePromptLibrary([parsePromptFile('.codexr/prompts/t.md', '---\nname: t\n---\nH={{hotspots}}\nS={{selection}}\nF={{file}}\nD={{diff}}')!]);
        const result = await expandLibraryCommand('/t now', prompts, [], ROOTS, sources, { selection: 'a.ts (lines 1-2):\nx', file: 'a.ts:\ncode' });
        assert.equal(result.prompt?.name, 't');
        assert.equal(result.text, 'H=1. src/b.ts: maxComplexity=27\nS=a.ts (lines 1-2):\nx\nF=a.ts:\ncode\nD=(unavailable: The project is not a Git repository, so it has no diff.)\n\nnow');
        const untouched = await expandLibraryCommand('/compact', prompts, ['compact'], ROOTS, sources, {});
        assert.deepEqual(untouched, { text: '/compact', prompt: null });
    });
});

describe('buildPromptBlocks with context and images (#522)', () => {
    it('adds context blocks as text and images as image blocks, after files and selections', () => {
        const blocks = buildPromptBlocks('Fix', [{ kind: 'file', absolutePath: '/p/a.ts', relativePath: 'a.ts', text: 'code' }], true, {
            contexts: fitContextBlocks([{ label: '@hotspots', body: 'top' }]),
            images: [{ mimeType: 'image/png', data: 'AAAA' }],
        });
        assert.deepEqual(blocks.map((block) => block.type), ['text', 'resource', 'text', 'image']);
        assert.deepEqual(blocks[2], { type: 'text', text: '<context source="@hotspots">\ntop\n</context>' });
        assert.deepEqual(blocks[3], { type: 'image', mimeType: 'image/png', data: 'AAAA' });
        assert.deepEqual(buildPromptBlocks('t', [], false).map((block) => block.type), ['text']);
    });
});

describe('composer helpers (#522, #528, renderer)', () => {
    const prompts: PromptCommandView[] = [
        { name: 'xr-review-turn', description: 'Review', source: 'builtin', placeholders: ['diff', 'hotspots'] },
        { name: 'tidy', description: 'Tidy', source: 'project', placeholders: ['selection', 'file', 'problems'] },
        { name: 'compact', description: 'Mine', source: 'project', placeholders: [] },
    ];
    const snapshots: ComposerSnapshots = {
        selection: () => ({ kind: 'selection', path: 'a.ts', startLine: 1, endLine: 2, text: 'x' }),
        activeFile: () => 'a.ts',
        problems: () => 'P',
        terminal: () => 'T',
    };

    it('merges the library after the agent\'s commands without shadowing them', () => {
        const merged = mergeSlashCommands([{ name: 'compact', description: 'Agent compact' }], prompts);
        assert.deepEqual(merged.map((command) => [command.name, command.library ?? 'agent']), [['compact', 'agent'], ['xr-review-turn', 'builtin'], ['tidy', 'project']]);
    });

    it('snapshots @problems and @terminal (chips or typed), once each', () => {
        const out = promptAttachmentsFor('see @terminal and @problems', [{ kind: 'context', context: 'problems' }, { kind: 'context', context: 'metrics', path: 'a.ts' }, { kind: 'file', path: 'b.ts' }], snapshots, prompts, []);
        assert.deepEqual(out, [
            { kind: 'context', context: 'problems', text: 'P' },
            { kind: 'context', context: 'metrics', path: 'a.ts' },
            { kind: 'file', path: 'b.ts' },
            { kind: 'context', context: 'terminal', text: 'T' },
        ]);
    });

    it('caps a panel snapshot at the context budget, so a long Problems list does not make the message fail (#537)', () => {
        const long = `${'e'.repeat(CONTEXT_BUDGET_CHARS)}TAIL`;
        const big: ComposerSnapshots = { ...snapshots, problems: () => `HEAD${long}`, terminal: () => `HEAD${long}` };
        const out = promptAttachmentsFor('@terminal @problems', [], big, prompts, []);
        for (const item of out) {
            assert.ok(item.kind === 'context' && (item.text?.length ?? 0) <= CONTEXT_BUDGET_CHARS);
        }
        assert.ok(capSnapshot('terminal', `HEAD${long}`).endsWith('TAIL'));
        assert.ok(capSnapshot('problems', `HEAD${long}`).startsWith('HEAD'));
        assert.equal(capSnapshot('problems', 'short'), 'short');
        const inline = promptAttachmentsFor('/tidy', [], big, prompts, []).find((item) => item.kind === 'context');
        assert.ok(inline?.kind === 'context' && (inline.text?.length ?? 0) <= CONTEXT_BUDGET_CHARS);
    });

    it('sends a library command the snapshots its placeholders need, inline', () => {
        assert.deepEqual(promptAttachmentsFor('/tidy', [], snapshots, prompts, []), [
            { kind: 'selection', path: 'a.ts', startLine: 1, endLine: 2, text: 'x', inline: true },
            { kind: 'file', path: 'a.ts', inline: true },
            { kind: 'context', context: 'problems', text: 'P', inline: true },
        ]);
        assert.deepEqual(promptAttachmentsFor('/xr-review-turn', [], snapshots, prompts, []), []);
        assert.deepEqual(promptAttachmentsFor('/tidy', [], snapshots, prompts, [{ name: 'tidy', description: 'agent' }]), []);
    });

    it('gates images on the agent\'s capability, type, size and count; thumbnails keep proportions', () => {
        assert.equal(imageRejection('image/png', 10, 0, undefined), 'chat.image.unsupported');
        assert.equal(imageRejection('image/png', 10, 0, false), 'chat.image.unsupported');
        assert.equal(imageRejection('image/bmp', 10, 0, true), 'chat.image.type');
        assert.equal(imageRejection('image/png', 6 * 1024 * 1024, 0, true), 'chat.image.size');
        assert.equal(imageRejection('image/png', 10, 8, true), 'chat.image.tooMany');
        assert.equal(imageRejection('image/webp', 10, 0, true), null);
        assert.deepEqual(thumbnailSize(400, 200), { width: 96, height: 48 });
        assert.deepEqual(thumbnailSize(20, 10), { width: 20, height: 10 });
    });
});
