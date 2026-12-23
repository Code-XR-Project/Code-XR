import type { VoiceLang } from './voiceOutputProtocol';

/**
 * #1200: the AI's face on the video call greets whoever starts or joins the
 * session, by name. The page of the person who arrives asks for it once it
 * can hear it, and the server chooses the words, so a guest can say in which
 * language and nothing else.
 *
 *   agent-greet-me  { lang, tab, back }     page → server; `tab` is random and lasts as long as the browser's tab
 *   agent-greeting  { stream, text, lang }  server → everybody; its sound follows as `agent-voice-heard`
 *
 * The browser side is templates/components/codexr/agent-call/
 * codexrAgentCallRuntime.js and must match. Pure: no I/O.
 */

export const AGENT_GREET_ME_MESSAGE = 'agent-greet-me';
export const AGENT_GREETING_MESSAGE = 'agent-greeting';
/** How the runtimes tell the sound of a greeting from that of the chat. */
export const GREETING_STREAM_PREFIX = 'greeting-';

/** `{name}` goes with the comma or the space before it, so a name that cannot be said leaves a whole sentence. */
const PHRASES: Readonly<Record<VoiceLang, { readonly arrived: readonly string[]; readonly back: readonly string[] }>> = {
    es: {
        arrived: [
            'Bienvenido, {name}.',
            'Bienvenido a la sesión, {name}.',
            'Hola, {name}. Qué bien tenerte aquí.',
            'Hola, {name}. Te doy la bienvenida a la sesión.',
            'Hola, {name}. Cuando quieras, empezamos.',
        ],
        back: [
            'Me alegro de que estés de vuelta, {name}.',
            'Bienvenido de nuevo, {name}.',
            'Hola otra vez, {name}.',
            'Qué bien verte de nuevo, {name}.',
            'Hola, {name}. Seguimos donde lo dejamos.',
        ],
    },
    en: {
        arrived: [
            'Welcome, {name}.',
            'Welcome to the session, {name}.',
            'Hello, {name}. It is good to have you here.',
            'Hi, {name}. Nice to meet you.',
            'Hello, {name}. We can start whenever you like.',
        ],
        back: [
            'I am glad you are back, {name}.',
            'Welcome back, {name}.',
            'Hello again, {name}.',
            'It is good to see you again, {name}.',
            'Hi, {name}. Let us pick up where we left off.',
        ],
    },
};

/** Who has set no name. The room's own random one is for telling avatars apart, not for calling a person by it. */
const UNNAMED: Readonly<Record<VoiceLang, string>> = { es: 'Usuario', en: 'User' };

export interface GreetingRequest {
    readonly lang: VoiceLang;
    readonly tab: string;
    /** This browser has been greeted before. */
    readonly back: boolean;
}

/** One `agent-greet-me` message, or null when malformed. */
export function parseGreetingRequest(payload: unknown): GreetingRequest | null {
    const value = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const tab = value['tab'];
    if (typeof tab !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(tab)) {
        return null;
    }
    return { lang: value['lang'] === 'es' ? 'es' : 'en', tab, back: value['back'] === true };
}

export interface Greeting {
    /** With the name as the room shows it. */
    readonly text: string;
    /** With what a voice can say of the name: no emoji nor symbols. */
    readonly spoken: string;
}

const withName = (phrase: string, name: string): string => (name ? phrase.replace('{name}', () => name) : phrase.replace(/,? \{name\}/, ''));

/** `name` is empty for who has set none. One of the phrases, never `previous` (the phrase of the last greeting). */
export function composeGreeting(request: Pick<GreetingRequest, 'lang' | 'back'>, name: string, previous: string | null, random: () => number = Math.random): Greeting & { phrase: string } {
    const phrases = PHRASES[request.lang][request.back ? 'back' : 'arrived'].filter((phrase) => phrase !== previous);
    const phrase = phrases[Math.floor(random() * phrases.length)] ?? phrases[0]!;
    const shown = name.trim() || UNNAMED[request.lang];
    const sayable = shown.replace(/[^\p{L}\p{M}\p{N} .'’-]+/gu, ' ').replace(/\s+/g, ' ').trim();
    return { phrase, text: withName(phrase, shown), spoken: withName(phrase, sayable) };
}
