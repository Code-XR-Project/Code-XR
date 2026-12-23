/** Reading what a person typed after a command, and what a hook sent. */

/** Without the quotes around the whole of it, which a path with spaces needs in a terminal. */
export const unquote = (text: string): string => text.replace(/^(["'])(.*)\1$/, '$2');

/** The Claude Code session a tool call is about; '' when it names none. */
export const sessionOf = (args: Record<string, unknown>): string => (typeof args['session'] === 'string' ? args['session'].trim() : '');
