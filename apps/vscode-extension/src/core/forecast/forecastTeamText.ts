import type { TeamLocale } from './forecastTeamModels';

/**
 * Every word of the newcomer tour (#1011) a person reads or hears, English
 * and Spanish, with the same keys (a unit test walks them). People appear as
 * `{@n}` tokens (forecastTeamModels.ts); numbers, paths and dates are never
 * translated. The Spanish is what a Spanish developer would write, not a
 * word-by-word rendering. Erasable TypeScript only (the IDE strips types).
 */

export interface TeamStrings {
    readonly locale: TeamLocale;
    readonly months: readonly string[];
    readonly date: (month: string, year: number) => string;
    readonly join: (items: readonly string[]) => string;
    readonly root: string;
    readonly labels: {
        readonly history: string; readonly team: string; readonly tour: string; readonly founded: string; readonly stillHere: string;
        readonly ask: string; readonly lately: string; readonly hot: string; readonly orphaned: string; readonly why: string;
        readonly careful: string; readonly largest: string; readonly replay: string;
    };
    readonly intro: {
        readonly title: (root: string) => string;
        readonly subtitle: string;
        readonly history: (commits: number, from: string, to: string) => string;
        readonly team: (people: number, active: number) => string;
        readonly plan: (stops: number, areas: number) => string;
        readonly narration: (root: string, commits: number, from: string, people: number, active: number) => string;
    };
    readonly origins: {
        readonly title: string;
        readonly subtitle: (date: string) => string;
        readonly founded: (founder: string, date: string) => string;
        readonly stillHere: (count: number, names: string) => string;
        readonly narration: (date: string, founder: string, count: number) => string;
    };
    readonly area: {
        readonly subtitle: (position: number, total: number, files: number) => string;
        readonly ask: (people: string) => string;
        readonly nobody: string;
        readonly busy: (commits: number, date: string) => string;
        readonly quiet: (date: string) => string;
        readonly never: string;
        readonly hot: (file: string) => string;
        readonly orphaned: (count: number) => string;
        readonly narration: (area: string, files: number, ask: string, recent: number) => string;
        readonly narrationNobody: (area: string, files: number) => string;
    };
    readonly hotspot: {
        readonly subtitle: string;
        readonly why: (commits: number, people: number) => string;
        readonly narration: (file: string, commits: number, ask: string) => string;
        readonly narrationNobody: (file: string, commits: number) => string;
    };
    readonly orphans: {
        readonly title: string;
        readonly subtitle: (count: number, share: string) => string;
        readonly careful: string;
        readonly narration: (count: number) => string;
    };
    readonly start: {
        readonly title: string;
        readonly subtitle: string;
        readonly row: (ask: string) => string;
        readonly narration: (files: string) => string;
    };
    readonly people: {
        readonly title: string;
        readonly subtitle: string;
        readonly knows: (commits: number, areas: string) => string;
        readonly replay: string;
        readonly narration: (people: string) => string;
    };
}

function joinWith(and: string): (items: readonly string[]) => string {
    return (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`);
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const TEAM_TEXT: Readonly<Record<TeamLocale, TeamStrings>> = Object.freeze({
    en: {
        locale: 'en',
        months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
        date: (month, year) => `${month} ${year}`,
        join: joinWith('and'),
        root: 'the root folder',
        labels: {
            history: 'History', team: 'Team', tour: 'Tour', founded: 'Founded', stillHere: 'Still here',
            ask: 'Ask', lately: 'Lately', hot: 'Hot', orphaned: 'Orphaned', why: 'Why',
            careful: 'Careful', largest: 'Largest', replay: 'Replay',
        },
        intro: {
            title: (root) => `Welcome to ${root}`,
            subtitle: 'Newcomer tour',
            history: (commits, from, to) => `${plural(commits, 'commit', 'commits')} from ${from} to ${to}.`,
            team: (people, active) => `${plural(people, 'person', 'people')} wrote it; ${active} of them committed lately.`,
            plan: (stops, areas) => `${stops} stops: how it started, ${plural(areas, 'area', 'areas')} and who to ask, what is hot, where to start. Say "next" or "stop tour".`,
            narration: (root, commits, from, people, active) => `Welcome to ${root}. ${plural(commits, 'commit', 'commits')} since ${from}, by ${plural(people, 'person', 'people')}; ${active} of them are active now. Let me show you around.`,
        },
        origins: {
            title: 'How it started',
            subtitle: (date) => `First commit: ${date}`,
            founded: (founder, date) => `${founder} made the first commit in ${date}.`,
            stillHere: (count, names) => `${plural(count, 'of the first files is', 'of the first files are')} still here: ${names}.`,
            narration: (date, founder, count) => `It all started in ${date}, when ${founder} made the first commit. ${plural(count, 'of those first files is', 'of those first files are')} still here, lit in the city.`,
        },
        area: {
            subtitle: (position, total, files) => `Area ${position} of ${total}  -  ${plural(files, 'file', 'files')}`,
            ask: (people) => `${people}.`,
            nobody: 'Nobody active knows this area: read its history first.',
            busy: (commits, date) => `${plural(commits, 'commit', 'commits')} in the last 90 days, the last one in ${date}.`,
            quiet: (date) => `Quiet: no commit in the last 90 days, the last one in ${date}.`,
            never: 'No commit in the history read.',
            hot: (file) => `${file} changes the most.`,
            orphaned: (count) => `${plural(count, 'file nobody active knows', 'files nobody active knows')}.`,
            narration: (area, files, ask, recent) => `This is ${area}, ${plural(files, 'file', 'files')}. If you have questions, ask ${ask}. It had ${plural(recent, 'commit', 'commits')} in the last 90 days.`,
            narrationNobody: (area, files) => `This is ${area}, ${plural(files, 'file', 'files')}. Nobody active knows it any more, so read its history before you change it.`,
        },
        hotspot: {
            subtitle: 'Hot right now',
            why: (commits, people) => `${plural(commits, 'commit', 'commits')} lately, by ${plural(people, 'person', 'people')}.`,
            narration: (file, commits, ask) => `${file} is where the action is: ${plural(commits, 'recent commit', 'recent commits')}. Ask ${ask} about it.`,
            narrationNobody: (file, commits) => `${file} is where the action is: ${plural(commits, 'recent commit', 'recent commits')}.`,
        },
        orphans: {
            title: 'Nobody active knows these',
            subtitle: (count, share) => `${plural(count, 'file', 'files')}, ${share} of the city`,
            careful: 'Nobody who knows these files committed lately: read their history before you change them.',
            narration: (count) => `${plural(count, 'file has', 'files have')} no active owner. Read their history before you change them.`,
        },
        start: {
            title: 'Where to start',
            subtitle: 'Good first files to read',
            row: (ask) => `Small, alive and known: ask ${ask}.`,
            narration: (files) => `A good place to start: ${files}. They are small, alive, and someone active knows them.`,
        },
        people: {
            title: 'Who to ask',
            subtitle: 'Active people and their areas',
            knows: (commits, areas) => `${plural(commits, 'commit', 'commits')}, mostly in ${areas}.`,
            replay: 'Say "replay the history" to watch everyone at work.',
            narration: (people) => `That is the team. The most active people today are ${people}. Say replay the history to watch them at work.`,
        },
    },
    es: {
        locale: 'es',
        months: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
        date: (month, year) => `${month} de ${year}`,
        join: joinWith('y'),
        root: 'la carpeta raíz',
        labels: {
            history: 'Historial', team: 'Equipo', tour: 'Recorrido', founded: 'Origen', stillHere: 'Siguen aquí',
            ask: 'Pregunta a', lately: 'Últimamente', hot: 'Lo más activo', orphaned: 'Huérfanos', why: 'Por qué',
            careful: 'Cuidado', largest: 'Los mayores', replay: 'Repetición',
        },
        intro: {
            title: (root) => `Bienvenido a ${root}`,
            subtitle: 'Visita guiada',
            history: (commits, from, to) => `${plural(commits, 'commit', 'commits')} desde ${from} hasta ${to}.`,
            team: (people, active) => `${plural(people, 'persona lo ha escrito', 'personas lo han escrito')}; ${active} han hecho commits últimamente.`,
            plan: (stops, areas) => `${stops} paradas: cómo empezó, ${plural(areas, 'zona', 'zonas')} y a quién preguntar, qué está activo y por dónde empezar. Di "siguiente" o "termina el recorrido".`,
            narration: (root, commits, from, people, active) => `Bienvenido a ${root}. ${plural(commits, 'commit', 'commits')} desde ${from}, de ${plural(people, 'persona', 'personas')}; ${active} siguen activas. Te lo enseño.`,
        },
        origins: {
            title: 'Cómo empezó',
            subtitle: (date) => `Primer commit: ${date}`,
            founded: (founder, date) => `${founder} hizo el primer commit en ${date}.`,
            stillHere: (count, names) => `${count === 1 ? 'Sigue aquí 1 de los primeros archivos' : `Siguen aquí ${count} de los primeros archivos`}: ${names}.`,
            narration: (date, founder, count) => `Todo empezó en ${date}, cuando ${founder} hizo el primer commit. ${count === 1 ? 'Sigue aquí 1 de aquellos primeros archivos' : `Siguen aquí ${count} de aquellos primeros archivos`}, iluminados en la ciudad.`,
        },
        area: {
            subtitle: (position, total, files) => `Zona ${position} de ${total}  -  ${plural(files, 'archivo', 'archivos')}`,
            ask: (people) => `${people}.`,
            nobody: 'Nadie activo conoce esta zona: lee su historial primero.',
            busy: (commits, date) => `${plural(commits, 'commit', 'commits')} en los últimos 90 días, el último en ${date}.`,
            quiet: (date) => `Tranquila: ningún commit en los últimos 90 días, el último en ${date}.`,
            never: 'Ningún commit en el historial leído.',
            hot: (file) => `${file} es el que más cambia.`,
            orphaned: (count) => `${plural(count, 'archivo que nadie activo conoce', 'archivos que nadie activo conoce')}.`,
            narration: (area, files, ask, recent) => `Esto es ${area}, ${plural(files, 'archivo', 'archivos')}. Si tienes dudas, pregunta a ${ask}. Ha tenido ${plural(recent, 'commit', 'commits')} en los últimos 90 días.`,
            narrationNobody: (area, files) => `Esto es ${area}, ${plural(files, 'archivo', 'archivos')}. Ya nadie activo la conoce, así que lee su historial antes de cambiarla.`,
        },
        hotspot: {
            subtitle: 'Lo más activo ahora',
            why: (commits, people) => `${plural(commits, 'commit', 'commits')} últimamente, de ${plural(people, 'persona', 'personas')}.`,
            narration: (file, commits, ask) => `${file} es donde está la acción: ${plural(commits, 'commit reciente', 'commits recientes')}. Pregunta a ${ask} por él.`,
            narrationNobody: (file, commits) => `${file} es donde está la acción: ${plural(commits, 'commit reciente', 'commits recientes')}.`,
        },
        orphans: {
            title: 'Nadie activo conoce estos',
            subtitle: (count, share) => `${plural(count, 'archivo', 'archivos')}, el ${share} de la ciudad`,
            careful: 'Nadie que conozca estos archivos ha hecho commits últimamente: lee su historial antes de cambiarlos.',
            narration: (count) => `${plural(count, 'archivo no tiene', 'archivos no tienen')} dueño activo. Lee su historial antes de cambiarlos.`,
        },
        start: {
            title: 'Por dónde empezar',
            subtitle: 'Buenos primeros archivos para leer',
            row: (ask) => `Pequeño, vivo y conocido: pregunta a ${ask}.`,
            narration: (files) => `Un buen sitio para empezar: ${files}. Son pequeños, están vivos y alguien activo los conoce.`,
        },
        people: {
            title: 'A quién preguntar',
            subtitle: 'Personas activas y sus zonas',
            knows: (commits, areas) => `${plural(commits, 'commit', 'commits')}, sobre todo en ${areas}.`,
            replay: 'Di "reproduce el historial" para ver a todos trabajando.',
            narration: (people) => `Este es el equipo. Las personas más activas hoy son ${people}. Di reproduce el historial para verlos trabajar.`,
        },
    },
});

/** "March 2021" / "marzo de 2021" (UTC, so every machine says the same). */
export function teamDate(ms: number | null, strings: TeamStrings): string {
    if (ms === null || !Number.isFinite(ms)) { return '?'; }
    const date = new Date(ms);
    return strings.date(strings.months[date.getUTCMonth()], date.getUTCFullYear());
}
