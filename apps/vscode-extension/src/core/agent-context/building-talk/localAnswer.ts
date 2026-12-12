/**
 * The building's own voice (#996, epic #994): a short first-person answer
 * composed from the dossier's facts, in English or Spanish, with no network
 * and no model. Every sentence is built from a fact and the fact's id is
 * cited, so the answer can be checked line by line in the bubble. When the
 * evidence a question needs is missing, the building says so instead of
 * guessing.
 *
 * Pure. Shared by the scene's room handler and the editors' commands.
 */
import { factOf, type DossierFact, type DossierTopic, type FileDossier } from './fileDossier';
import { classifyQuestion, suggestionsAfter, type TalkIntent, type TalkLang } from './questionIntent';

export type AnswerSource = 'local' | 'ai';

export interface BuildingAnswer {
    /** The answer, plain text (it is also read aloud): no ids, no Markdown. */
    readonly text: string;
    /** Ids of the facts the answer rests on, in dossier order. */
    readonly cites: readonly string[];
    readonly intent: TalkIntent;
    readonly lang: TalkLang;
    readonly source: AnswerSource;
    /** Follow-up questions to offer as chips. */
    readonly suggestions: readonly string[];
    /** AI only: citations that named no fact (dropped). */
    readonly unsupported?: readonly string[];
    /** AI only: which provider answered ("Claude Code", "GitHub Copilot"...). */
    readonly provider?: string;
    /** Why the AI was not used, when it was asked for and the local answer stands in. */
    readonly fallbackReason?: string;
}

type Data = Readonly<Record<string, unknown>>;

const num = (data: Data, key: string): number => (typeof data[key] === 'number' ? data[key] as number : 0);
const str = (data: Data, key: string): string => (typeof data[key] === 'string' ? data[key] as string : '');
const pct = (share: number): string => `${Math.round(share * 100)}%`;

const MONTHS: Readonly<Record<TalkLang, readonly string[]>> = {
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
};

/** "12 March 2025" / "12 de marzo de 2025". */
export function spokenDate(time: number, lang: TalkLang): string {
    const date = new Date(time);
    const day = date.getUTCDate();
    const month = MONTHS[lang][date.getUTCMonth()];
    const year = date.getUTCFullYear();
    return lang === 'es' ? `${day} de ${month} de ${year}` : `${day} ${month} ${year}`;
}

/** "3 days ago" / "hace 3 días", in the coarsest unit that is at least 1. */
export function spokenAgo(days: number, lang: TalkLang): string {
    const unit = (count: number, en: string, es: string, esPlural: string): string => (lang === 'es'
        ? `hace ${count} ${count === 1 ? es : esPlural}`
        : `${count} ${en}${count === 1 ? '' : 's'} ago`);
    if (days < 1) {
        return lang === 'es' ? 'hoy' : 'today';
    }
    if (days < 60) {
        return unit(days, 'day', 'día', 'días');
    }
    if (days < 730) {
        return unit(Math.round(days / 30), 'month', 'mes', 'meses');
    }
    return unit(Math.round(days / 365), 'year', 'año', 'años');
}

function quoteSubject(subject: string): string {
    const clean = subject.replace(/\s+/g, ' ').trim();
    return `"${clean.length > 70 ? `${clean.slice(0, 69)}…` : clean}"`;
}

function joinList(items: readonly string[], lang: TalkLang): string {
    if (items.length <= 1) {
        return items.join('');
    }
    return `${items.slice(0, -1).join(', ')} ${lang === 'es' ? 'y' : 'and'} ${items[items.length - 1]}`;
}

/** Sentences and the facts they used. */
class Composer {
    private readonly sentences: string[] = [];
    private readonly used = new Set<string>();

    private readonly dossier: FileDossier;
    readonly lang: TalkLang;

    // Plain fields, no parameter properties: the IDE's tests load the core with Node's type stripping.
    constructor(dossier: FileDossier, lang: TalkLang) {
        this.dossier = dossier;
        this.lang = lang;
    }

    fact(topic: DossierTopic): DossierFact | null {
        return factOf(this.dossier, topic);
    }

    facts(topic: DossierTopic): DossierFact[] {
        return this.dossier.facts.filter((fact) => fact.topic === topic);
    }

    say(text: string, ...facts: (DossierFact | null)[]): void {
        this.sentences.push(text);
        for (const fact of facts) {
            if (fact) {
                this.used.add(fact.id);
            }
        }
    }

    t(en: string, es: string): string {
        return this.lang === 'es' ? es : en;
    }

    get length(): number {
        return this.sentences.length;
    }

    get name(): string {
        return this.dossier.name;
    }

    noHistory(): string {
        const history = this.dossier.history;
        if (!history || history.status === 'no-git') {
            return this.t('I have no Git history here, so I cannot tell my story.', 'Aquí no tengo historial de Git, así que no puedo contar mi historia.');
        }
        if (history.status === 'untracked') {
            return this.t('Git has no commit of me yet: I am new or ignored.', 'Git aún no tiene ningún commit mío: soy nuevo o estoy ignorado.');
        }
        return this.t('I could not read my Git history this time.', 'Esta vez no he podido leer mi historial de Git.');
    }

    result(intent: TalkIntent): BuildingAnswer {
        const order = new Map(this.dossier.facts.map((fact, index) => [fact.id, index]));
        return {
            text: this.sentences.join(' '),
            cites: [...this.used].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)),
            intent,
            lang: this.lang,
            source: 'local',
            suggestions: suggestionsAfter(intent, this.lang),
        };
    }
}

// ------------------------------------------------------------------ per intent

function sayComplexity(c: Composer): void {
    const complexity = c.fact('complexity');
    if (!complexity) {
        c.say(c.t('The analysis has no complexity figures for me.', 'El análisis no tiene cifras de complejidad mías.'));
        return;
    }
    sayComplexityLevel(c, complexity);
    const functions = c.fact('functions');
    const top = topFunctions(functions);
    if (top.length > 0) {
        const names = top.slice(0, 2).map((fn) => `${fn.name} (${fn.complexity})`);
        c.say(c.t(`Most of it is in ${joinList(names, 'en')}.`, `Casi todo está en ${joinList(names, 'es')}.`), functions);
    }
    const maintainability = c.fact('maintainability');
    if (maintainability && num(maintainability.data, 'index') < 70) {
        c.say(c.t(`My maintainability index is ${num(maintainability.data, 'index')} of 100.`, `Mi índice de mantenibilidad es ${num(maintainability.data, 'index')} sobre 100.`), maintainability);
    }
    const fixes = c.fact('fixes');
    if (fixes && num(fixes.data, 'count') >= 2 && num(fixes.data, 'share') >= 0.2) {
        c.say(c.t(`That has a cost: ${pct(num(fixes.data, 'share'))} of my commits were bug fixes.`, `Y eso tiene un precio: el ${pct(num(fixes.data, 'share'))} de mis commits fueron arreglos de fallos.`), fixes);
    }
}

function topFunctions(functions: DossierFact | null): { name: string; complexity: number }[] {
    return functions && Array.isArray(functions.data['top']) ? functions.data['top'] as { name: string; complexity: number }[] : [];
}

function sayComplexityLevel(c: Composer, complexity: DossierFact): void {
    const max = num(complexity.data, 'max');
    const over = num(complexity.data, 'high') + num(complexity.data, 'critical');
    if (max < 10 && over === 0) {
        c.say(c.t(`Honestly, I am not very complex: my most complex function only reaches a cyclomatic complexity of ${max}.`,
            `La verdad es que no soy muy complejo: mi función más compleja solo llega a una complejidad ciclomática de ${max}.`), complexity);
        return;
    }
    const extra = over > 0
        ? c.t(`, and ${over} of my functions are above the high-complexity threshold`, `, y ${over} de mis funciones pasan el umbral de complejidad alta`)
        : '';
    c.say(c.t(`I am complex because my most complex function reaches a cyclomatic complexity of ${max}${extra}.`,
        `Soy complejo porque mi función más compleja llega a una complejidad ciclomática de ${max}${extra}.`), complexity);
}

function sayHistory(c: Composer): void {
    const history = c.fact('history');
    if (!history) {
        c.say(c.noHistory());
        return;
    }
    const d = history.data;
    const created = num(d, 'createdAt');
    const truncated = d['truncated'] === true;
    c.say(truncated
        ? c.t(`I have more than ${num(d, 'commits')} commits; the oldest I read is from ${spokenDate(created, 'en')}, by ${str(d, 'createdBy')}.`,
            `Tengo más de ${num(d, 'commits')} commits; el más antiguo que he leído es del ${spokenDate(created, 'es')}, de ${str(d, 'createdBy')}.`)
        : c.t(`${str(d, 'createdBy')} created me on ${spokenDate(created, 'en')}, and I have had ${num(d, 'commits')} commits since.`,
            `${str(d, 'createdBy')} me creó el ${spokenDate(created, 'es')}, y desde entonces he tenido ${num(d, 'commits')} commits.`), history);
    c.say(c.t(`My last change was ${spokenAgo(num(d, 'idleDays'), 'en')}, by ${str(d, 'lastBy')}: ${quoteSubject(str(d, 'lastSubject'))}.`,
        `Mi último cambio fue ${spokenAgo(num(d, 'idleDays'), 'es')}, de ${str(d, 'lastBy')}: ${quoteSubject(str(d, 'lastSubject'))}.`), history);
    const recent = c.fact('recent');
    if (recent) {
        const commits = num(recent.data, 'commits');
        c.say(commits === 0
            ? c.t(`Nobody has touched me in the last ${num(recent.data, 'days')} days.`, `Nadie me ha tocado en los últimos ${num(recent.data, 'days')} días.`)
            : c.t(`In the last ${num(recent.data, 'days')} days I changed ${commits} times (+${num(recent.data, 'added')} / -${num(recent.data, 'deleted')} lines).`,
                `En los últimos ${num(recent.data, 'days')} días he cambiado ${commits} veces (+${num(recent.data, 'added')} / -${num(recent.data, 'deleted')} líneas).`), recent);
    }
    const renames = c.fact('renames');
    const previous = Array.isArray(renames?.data['previous']) ? renames!.data['previous'] as string[] : [];
    if (previous.length > 0) {
        c.say(c.t(`I used to be called ${previous[0]}.`, `Antes me llamaba ${previous[0]}.`), renames);
    }
}

function sayAuthors(c: Composer): void {
    const authors = c.fact('authors');
    const knowledge = c.fact('knowledge');
    if (!authors && !knowledge) {
        c.say(c.noHistory());
        return;
    }
    if (authors) {
        sayWriters(c, authors);
    }
    if (knowledge) {
        sayKnowers(c, knowledge);
    }
}

function sayWriters(c: Composer, authors: DossierFact): void {
    const top = (authors.data['top'] as { name: string; commits: number; share: number }[]) ?? [];
    const first = top[0];
    if (first) {
        c.say(c.t(`${first.name} wrote most of me: ${first.commits} commits, ${pct(first.share)} of my history.`,
            `${first.name} es quien más me ha escrito: ${first.commits} commits, el ${pct(first.share)} de mi historia.`), authors);
    }
    const others = top.slice(1, 3).map((author) => `${author.name} (${author.commits})`);
    if (others.length > 0) {
        c.say(c.t(`${joinList(others, 'en')} also worked on me; ${num(authors.data, 'count')} people in total.`,
            `También me han trabajado ${joinList(others, 'es')}; ${num(authors.data, 'count')} personas en total.`), authors);
    }
}

function sayKnowers(c: Composer, knowledge: DossierFact): void {
    const owners = (knowledge.data['owners'] as { name: string; active: boolean; significant: boolean }[]) ?? [];
    if (knowledge.data['orphaned'] === true) {
        c.say(c.t('But none of the people who really know me has committed lately: nobody active knows me well.',
            'Pero ninguna de las personas que me conocen de verdad ha hecho commits últimamente: nadie activo me conoce bien.'), knowledge);
    } else if (num(knowledge.data, 'activeOwners') === 1) {
        const owner = owners.find((candidate) => candidate.significant && candidate.active) ?? owners[0];
        c.say(c.t(`Only one active person really knows me: ${owner?.name ?? 'one author'}. Ask them to review changes.`,
            `Solo una persona activa me conoce de verdad: ${owner?.name ?? 'un autor'}. Pídele que revise los cambios.`), knowledge);
    } else {
        c.say(c.t(`${num(knowledge.data, 'activeOwners')} active people know me well, so I am in good hands.`,
            `${num(knowledge.data, 'activeOwners')} personas activas me conocen bien, así que estoy en buenas manos.`), knowledge);
    }
}

function sayBugs(c: Composer): void {
    const fixes = c.fact('fixes');
    const forecast = c.fact('forecast');
    if (!fixes && !forecast) {
        c.say(c.noHistory());
        return;
    }
    if (fixes) {
        const count = num(fixes.data, 'count');
        const latest = (fixes.data['latest'] as { subject: string; at: number }[]) ?? [];
        if (count === 0) {
            c.say(c.t('None of my commits looks like a bug fix so far.', 'Hasta ahora ninguno de mis commits parece un arreglo de fallos.'), fixes);
        } else {
            const total = Math.round(count / Math.max(num(fixes.data, 'share'), 1e-9));
            c.say(c.t(`${count} of my ${total} commits look like bug fixes (${pct(num(fixes.data, 'share'))}).`,
                `${count} de mis ${total} commits parecen arreglos de fallos (el ${pct(num(fixes.data, 'share'))}).`), fixes);
            if (latest[0]) {
                c.say(c.t(`The last one was on ${spokenDate(latest[0].at, 'en')}: ${quoteSubject(latest[0].subject)}.`,
                    `El último fue el ${spokenDate(latest[0].at, 'es')}: ${quoteSubject(latest[0].subject)}.`), fixes);
            }
        }
    }
    if (forecast) {
        c.say(c.t(`The Code Forecast gives me a ${pct(num(forecast.data, 'pFix'))} chance of needing another fix soon (rank ${num(forecast.data, 'rankFix')} of ${num(forecast.data, 'total')}).`,
            `El Code Forecast me da un ${pct(num(forecast.data, 'pFix'))} de probabilidad de necesitar otro arreglo pronto (puesto ${num(forecast.data, 'rankFix')} de ${num(forecast.data, 'total')}).`), forecast);
    }
}

const RISK_WORDS: Readonly<Record<TalkLang, Readonly<Record<string, string>>>> = {
    en: { HIGH: 'high', MEDIUM: 'medium', LOW: 'low' },
    es: { HIGH: 'alto', MEDIUM: 'medio', LOW: 'bajo' },
};

const KIND_WORDS: Readonly<Record<TalkLang, Readonly<Record<string, string>>>> = {
    en: { forecast: 'the forecast', cycle: 'a dependency cycle', hub: 'the modules that depend on me', sdp: 'unstable dependencies', complexity: 'my complexity', maintainability: 'my low maintainability', size: 'my size', anomaly: 'an unusual history event', knowledge: 'how few people know me' },
    es: { forecast: 'el pronóstico', cycle: 'un ciclo de dependencias', hub: 'los módulos que dependen de mí', sdp: 'dependencias inestables', complexity: 'mi complejidad', maintainability: 'mi baja mantenibilidad', size: 'mi tamaño', anomaly: 'un evento inusual de la historia', knowledge: 'lo poca gente que me conoce' },
};

const WEATHER_WORDS: Readonly<Record<TalkLang, Readonly<Record<string, string>>>> = {
    en: { storm: 'a storm', rain: 'rain', cloud: 'clouds', clear: 'a clear sky' },
    es: { storm: 'tormenta', rain: 'lluvia', cloud: 'nubes', clear: 'cielo despejado' },
};

function sayRisk(c: Composer): void {
    const risk = c.fact('risk');
    const forecast = c.fact('forecast');
    if (!risk && !forecast) {
        c.say(c.t('I cannot judge my risk: this analysis knows too little about me.', 'No puedo juzgar mi riesgo: este análisis sabe muy poco de mí.'));
        return;
    }
    if (forecast) {
        const weather = WEATHER_WORDS[c.lang][str(forecast.data, 'weather')] ?? str(forecast.data, 'weather');
        c.say(c.t(`The forecast over me is ${weather}: ${pct(num(forecast.data, 'pChange'))} chance of changing and ${pct(num(forecast.data, 'pFix'))} of a bug fix in the next window.`,
            `El pronóstico sobre mí es ${weather}: ${pct(num(forecast.data, 'pChange'))} de probabilidad de cambiar y ${pct(num(forecast.data, 'pFix'))} de un arreglo en la próxima ventana.`), forecast);
    }
    if (risk) {
        sayRiskLevel(c, risk);
    }
}

function sayRiskLevel(c: Composer, risk: DossierFact): void {
    const level = RISK_WORDS[c.lang][str(risk.data, 'level')] ?? str(risk.data, 'level');
    const kinds = [...new Set(((risk.data['kinds'] as string[] | undefined) ?? []).map((kind) => KIND_WORDS[c.lang][kind]).filter(Boolean))];
    const because = kinds.length > 0 ? c.t(`, because of ${joinList(kinds, 'en')}`, `, por ${joinList(kinds, 'es')}`) : '';
    c.say(c.t(`My overall risk before an edit is ${level}${because}.`, `Mi riesgo global antes de editarme es ${level}${because}.`), risk);
    const smell = c.facts('smell')[0];
    if (smell) {
        c.say(smellSentence(c, smell), smell);
    }
    const advice = (risk.data['advice'] as string[] | undefined) ?? [];
    if (advice.length > 0) {
        c.say(c.lang === 'en' ? advice[0] : 'Haz el cambio pequeño y pasa mis pruebas antes y después.', risk);
    }
}

function smellSentence(c: Composer, smell: DossierFact): string {
    const kind = str(smell.data, 'kind');
    if (c.lang === 'en') {
        return `Also, ${str(smell.data, 'why')}.`;
    }
    return kind === 'cycle' ? 'Además, estoy dentro de un ciclo de dependencias.'
        : kind === 'hub' ? 'Además, soy un nodo central: muchos módulos dependen de mí.'
            : kind === 'sdp' ? 'Además, rompo el principio de dependencias estables.'
                : 'Además, participé en un evento inusual de la historia del proyecto.';
}

function sayDependencies(c: Composer): void {
    const deps = c.fact('dependencies');
    if (!deps) {
        c.say(c.t('The dependency graph is not ready yet, so I do not know who depends on me.', 'El grafo de dependencias aún no está listo, así que no sé quién depende de mí.'));
        return;
    }
    const fanIn = num(deps.data, 'fanIn');
    const fanOut = num(deps.data, 'fanOut');
    c.say(c.t(`${fanIn} modules import me, and I import ${fanOut}.`, `${fanIn} módulos me importan, y yo importo ${fanOut}.`), deps);
    c.say(fanIn >= 10
        ? c.t('So a change in me ripples far: keep my exported API stable.', 'Así que un cambio en mí llega lejos: mantén estable mi API exportada.')
        : fanIn === 0
            ? c.t('Nothing in the analysis imports me: I am an entry point, or dead code.', 'Nada del análisis me importa: soy un punto de entrada, o código muerto.')
            : c.t('A change in me reaches a few places only.', 'Un cambio en mí llega solo a unos pocos sitios.'), deps);
    for (const smell of c.facts('smell').slice(0, 2)) {
        c.say(smellSentence(c, smell), smell);
    }
}

function sayRefactor(c: Composer): void {
    const complexity = c.fact('complexity');
    const size = c.fact('size');
    sayWhereToStart(c, complexity);
    if (size && num(size.data, 'lines') > 600) {
        c.say(c.t(`I am ${num(size.data, 'lines')} lines long: moving one responsibility to its own file would help.`,
            `Tengo ${num(size.data, 'lines')} líneas: llevar una responsabilidad a su propio fichero ayudaría.`), size);
    }
    const cycle = c.facts('smell').find((fact) => str(fact.data, 'kind') === 'cycle');
    if (cycle) {
        c.say(c.t('Break the dependency cycle I am in: move the shared type out, or invert one import.', 'Rompe el ciclo de dependencias en el que estoy: saca el tipo compartido o invierte un import.'), cycle);
    }
    const knowledge = c.fact('knowledge');
    if (knowledge && (knowledge.data['orphaned'] === true || num(knowledge.data, 'activeOwners') === 1)) {
        c.say(c.t('Few people know me, so explain the change well and ask for a review.', 'Poca gente me conoce, así que explica bien el cambio y pide una revisión.'), knowledge);
    }
    if (c.length === 0) {
        c.say(c.t('I do not need much: nothing in the analysis flags me. Keep me tested.', 'No necesito mucho: nada del análisis me señala. Mantenme con pruebas.'), complexity ?? size);
    }
}

function sayWhereToStart(c: Composer, complexity: DossierFact | null): void {
    const functions = c.fact('functions');
    const first = topFunctions(functions)[0];
    const max = complexity ? num(complexity.data, 'max') : 0;
    if (first && first.complexity >= 10) {
        c.say(c.t(`Start with ${first.name}: its cyclomatic complexity is ${first.complexity}. Split its branches into smaller functions, with a test for each.`,
            `Empieza por ${first.name}: su complejidad ciclomática es ${first.complexity}. Divide sus ramas en funciones más pequeñas, con una prueba para cada una.`), functions);
    } else if (max >= 10) {
        c.say(c.t(`Start with my most complex function (cyclomatic complexity ${max}): split its branches into smaller functions, with a test for each.`,
            `Empieza por mi función más compleja (complejidad ciclomática ${max}): divide sus ramas en funciones más pequeñas, con una prueba para cada una.`), complexity);
    }
}

function saySize(c: Composer): void {
    const size = c.fact('size');
    if (!size) {
        c.say(c.t('The analysis has no size figures for me.', 'El análisis no tiene cifras de tamaño mías.'));
        return;
    }
    const lines = num(size.data, 'lines');
    const fns = num(size.data, 'functions');
    c.say(c.t(`I have ${lines} lines and ${fns} functions.`, `Tengo ${lines} líneas y ${fns} funciones.`), size);
    c.say(lines > 600
        ? c.t('That is large: more than one responsibility probably lives here.', 'Es mucho: seguramente aquí vive más de una responsabilidad.')
        : c.t('That is a reasonable size.', 'Es un tamaño razonable.'), size);
    const recent = c.fact('recent');
    if (recent && num(recent.data, 'added') > 0) {
        c.say(c.t(`In the last ${num(recent.data, 'days')} days I grew by ${num(recent.data, 'added')} lines and lost ${num(recent.data, 'deleted')}.`,
            `En los últimos ${num(recent.data, 'days')} días he ganado ${num(recent.data, 'added')} líneas y perdido ${num(recent.data, 'deleted')}.`), recent);
    }
}

function saySummary(c: Composer, confident: boolean): void {
    const size = c.fact('size');
    const language = size ? str(size.data, 'language') : '';
    c.say(size
        ? c.t(`I am ${c.name}, ${language ? `a ${language} file` : 'a file'} of ${num(size.data, 'lines')} lines and ${num(size.data, 'functions')} functions.`,
            `Soy ${c.name}, ${language ? `un fichero ${language}` : 'un fichero'} de ${num(size.data, 'lines')} líneas y ${num(size.data, 'functions')} funciones.`)
        : c.t(`I am ${c.name}.`, `Soy ${c.name}.`), size);
    const history = c.fact('history');
    if (history) {
        c.say(c.t(`I have ${num(history.data, 'commits')} commits; my last change was ${spokenAgo(num(history.data, 'idleDays'), 'en')}.`,
            `Tengo ${num(history.data, 'commits')} commits; mi último cambio fue ${spokenAgo(num(history.data, 'idleDays'), 'es')}.`), history);
    }
    const risk = c.fact('risk');
    if (risk) {
        const level = RISK_WORDS[c.lang][str(risk.data, 'level')] ?? '';
        c.say(c.t(`My risk before an edit is ${level}.`, `Mi riesgo antes de editarme es ${level}.`), risk);
    }
    if (!confident) {
        c.say(c.t('Ask me why I am complex, who knows me, about my bugs or my risk.', 'Pregúntame por qué soy complejo, quién me conoce, por mis fallos o por mi riesgo.'));
    }
}

const SAYERS: Readonly<Record<Exclude<TalkIntent, 'summary'>, (c: Composer) => void>> = {
    complexity: sayComplexity,
    history: sayHistory,
    authors: sayAuthors,
    bugs: sayBugs,
    risk: sayRisk,
    dependencies: sayDependencies,
    refactor: sayRefactor,
    size: saySize,
};

/** The building's answer to `question`, from its dossier alone. */
export function answerLocally(dossier: FileDossier, question: string, preferredLang: TalkLang = 'en'): BuildingAnswer {
    const classified = classifyQuestion(question, preferredLang);
    const composer = new Composer(dossier, classified.lang);
    if (classified.intent === 'summary') {
        saySummary(composer, classified.confident);
    } else {
        SAYERS[classified.intent](composer);
    }
    return composer.result(classified.intent);
}
