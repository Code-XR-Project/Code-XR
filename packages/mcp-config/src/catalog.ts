/**
 * A curated catalogue of well-known Model Context Protocol servers (#709),
 * shared by the Code-XR IDE and the VS Code extension. Each entry is what a
 * person would otherwise copy from the server's README: how it starts (a
 * local command or a URL), what it needs (secret environment variables, a
 * path, a token) and where its documentation lives.
 *
 * Picking an entry only pre-fills a form: nothing here runs anything, and
 * every host still confirms the exact command line before a server starts.
 * Package names and URLs were checked against each project's README
 * (December 2026); an entry is never invented.
 */

export type LocalizedText = Readonly<{ en: string; es: string }>;

export const MCP_CATALOG_CATEGORIES = ['code', 'browser', 'data', 'docs', 'productivity', 'search', 'reasoning', 'design'] as const;
export type McpCatalogCategory = (typeof MCP_CATALOG_CATEGORIES)[number];

/** What the person needs on their computer for the command to work. */
export type McpRuntime = 'node' | 'python' | 'app' | 'none';

export interface McpCatalogInput {
    /**
     * `env`: an environment variable of a local server (its `key` is the
     * variable's name). `arg`: a value substituted for `${key}` in the
     * arguments. `token`: the bearer token of a remote server.
     */
    readonly kind: 'env' | 'arg' | 'token';
    readonly key: string;
    readonly label: LocalizedText;
    /** Kept in the OS secret store, typed in a masked field, never shown again. */
    readonly secret: boolean;
    readonly required: boolean;
    /** `path` fields get a folder hint; `url` fields are checked as URLs. */
    readonly valueType: 'text' | 'path' | 'url';
    /** An example value, shown as the field's placeholder. */
    readonly example?: string;
    readonly hint?: LocalizedText;
}

export interface McpCatalogEntry {
    /** Stable, lowercase, `[a-z0-9-]`. */
    readonly id: string;
    readonly name: string;
    /** Who maintains it. */
    readonly publisher: string;
    /** True when the publisher is the vendor of the product it connects to (or the MCP project itself). */
    readonly official: boolean;
    readonly description: LocalizedText;
    readonly category: McpCatalogCategory;
    /** Two letters for the tile: the catalogue shows no logos and fetches no images. */
    readonly monogram: string;
    readonly transport: 'stdio' | 'http';
    /** stdio: the executable and its arguments, with `${key}` for each `arg` input. */
    readonly command?: string;
    readonly args?: readonly string[];
    /** http: the Streamable HTTP endpoint. */
    readonly url?: string;
    readonly runtime: McpRuntime;
    readonly inputs: readonly McpCatalogInput[];
    readonly docsUrl: string;
    /** A note worth reading before adding it (sign-in needed elsewhere, archived upstream...). */
    readonly note?: LocalizedText;
}

const text = (en: string, es: string): LocalizedText => ({ en, es });

const MCP_SERVERS_REPO = 'https://github.com/modelcontextprotocol/servers/tree/main/src';

export const MCP_CATALOG: readonly McpCatalogEntry[] = [
    {
        id: 'github',
        name: 'GitHub',
        publisher: 'GitHub',
        official: true,
        description: text('Issues, pull requests, code search, Actions runs and repository files.', 'Issues, pull requests, búsqueda de código, ejecuciones de Actions y archivos del repositorio.'),
        category: 'code',
        monogram: 'GH',
        transport: 'http',
        url: 'https://api.githubcopilot.com/mcp/',
        runtime: 'none',
        inputs: [{
            kind: 'token', key: 'token', secret: true, required: true, valueType: 'text', example: 'github_pat_...',
            label: text('Personal access token', 'Token de acceso personal'),
            hint: text('A fine-grained token from github.com/settings/tokens, with the repositories and scopes the tools need.', 'Un token detallado de github.com/settings/tokens, con los repositorios y permisos que necesiten las herramientas.'),
        }],
        docsUrl: 'https://github.com/github/github-mcp-server',
    },
    {
        id: 'filesystem',
        name: 'Filesystem',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('Read, write, move and search files inside the folders you allow, and nowhere else.', 'Leer, escribir, mover y buscar archivos dentro de las carpetas que permitas, y en ninguna otra.'),
        category: 'code',
        monogram: 'FS',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '${folder}'],
        runtime: 'node',
        inputs: [{
            kind: 'arg', key: 'folder', secret: false, required: true, valueType: 'path', example: '/home/me/projects',
            label: text('Allowed folder', 'Carpeta permitida'),
            hint: text('The server can only touch files under this folder.', 'El servidor solo puede tocar archivos dentro de esta carpeta.'),
        }],
        docsUrl: `${MCP_SERVERS_REPO}/filesystem`,
    },
    {
        id: 'git',
        name: 'Git',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('Status, diffs, log, branches and commits of one local repository.', 'Estado, diffs, historial, ramas y commits de un repositorio local.'),
        category: 'code',
        monogram: 'GT',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-git', '--repository', '${repository}'],
        runtime: 'python',
        inputs: [{
            kind: 'arg', key: 'repository', secret: false, required: true, valueType: 'path', example: '/home/me/projects/app',
            label: text('Repository folder', 'Carpeta del repositorio'),
        }],
        docsUrl: `${MCP_SERVERS_REPO}/git`,
    },
    {
        id: 'playwright',
        name: 'Playwright',
        publisher: 'Microsoft',
        official: true,
        description: text('Drive a real browser through its accessibility tree: open pages, click, type, take screenshots.', 'Maneja un navegador real a través de su árbol de accesibilidad: abrir páginas, pulsar, escribir, capturar pantalla.'),
        category: 'browser',
        monogram: 'PW',
        transport: 'stdio',
        command: 'npx',
        args: ['@playwright/mcp@latest'],
        runtime: 'node',
        inputs: [],
        docsUrl: 'https://github.com/microsoft/playwright-mcp',
    },
    {
        id: 'chrome-devtools',
        name: 'Chrome DevTools',
        publisher: 'Google Chrome',
        official: true,
        description: text('Inspect a live Chrome: console, network requests, performance traces and the DOM.', 'Inspecciona un Chrome en marcha: consola, peticiones de red, trazas de rendimiento y el DOM.'),
        category: 'browser',
        monogram: 'CD',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'chrome-devtools-mcp@latest'],
        runtime: 'node',
        inputs: [],
        docsUrl: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    },
    {
        id: 'fetch',
        name: 'Fetch',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('Fetch a web page and return it as Markdown, in chunks.', 'Descarga una página web y la devuelve como Markdown, por partes.'),
        category: 'browser',
        monogram: 'FE',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-fetch'],
        runtime: 'python',
        inputs: [],
        docsUrl: `${MCP_SERVERS_REPO}/fetch`,
    },
    {
        id: 'context7',
        name: 'Context7',
        publisher: 'Upstash',
        official: true,
        description: text('Up-to-date, version-specific documentation and code examples for libraries.', 'Documentación y ejemplos de código actualizados y por versión de las bibliotecas.'),
        category: 'docs',
        monogram: 'C7',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@upstash/context7-mcp'],
        runtime: 'node',
        inputs: [],
        docsUrl: 'https://github.com/upstash/context7',
        note: text('Works without a key; an API key from context7.com raises the rate limits.', 'Funciona sin clave; una clave de context7.com amplía los límites de uso.'),
    },
    {
        id: 'memory',
        name: 'Memory',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('A local knowledge graph the agent can write to and recall across chats.', 'Un grafo de conocimiento local en el que el agente escribe y que recuerda entre chats.'),
        category: 'reasoning',
        monogram: 'ME',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-memory'],
        runtime: 'node',
        inputs: [],
        docsUrl: `${MCP_SERVERS_REPO}/memory`,
    },
    {
        id: 'sequential-thinking',
        name: 'Sequential thinking',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('A scratchpad tool for breaking a problem into revisable steps.', 'Una herramienta de borrador para dividir un problema en pasos que se pueden revisar.'),
        category: 'reasoning',
        monogram: 'ST',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
        runtime: 'node',
        inputs: [],
        docsUrl: `${MCP_SERVERS_REPO}/sequentialthinking`,
    },
    {
        id: 'time',
        name: 'Time',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('Current time and conversions between time zones.', 'Hora actual y conversiones entre zonas horarias.'),
        category: 'reasoning',
        monogram: 'TI',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-time'],
        runtime: 'python',
        inputs: [],
        docsUrl: `${MCP_SERVERS_REPO}/time`,
    },
    {
        id: 'postgres',
        name: 'Postgres',
        publisher: 'Crystal DBA',
        official: false,
        description: text('Query a PostgreSQL database, explain plans and check index and health issues.', 'Consulta una base de datos PostgreSQL, explica planes y revisa índices y salud.'),
        category: 'data',
        monogram: 'PG',
        transport: 'stdio',
        command: 'uvx',
        args: ['postgres-mcp', '--access-mode=restricted'],
        runtime: 'python',
        inputs: [{
            kind: 'env', key: 'DATABASE_URI', secret: true, required: true, valueType: 'url', example: 'postgresql://user:password@localhost:5432/db',
            label: text('Connection string', 'Cadena de conexión'),
            hint: text('Restricted mode: read-only transactions. Change the argument to --access-mode=unrestricted for writes.', 'Modo restringido: transacciones de solo lectura. Cambia el argumento a --access-mode=unrestricted para escribir.'),
        }],
        docsUrl: 'https://github.com/crystaldba/postgres-mcp',
    },
    {
        id: 'sqlite',
        name: 'SQLite',
        publisher: 'Model Context Protocol',
        official: true,
        description: text('Read and query a local SQLite database file.', 'Lee y consulta un archivo de base de datos SQLite local.'),
        category: 'data',
        monogram: 'SQ',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-sqlite', '--db-path', '${database}'],
        runtime: 'python',
        inputs: [{
            kind: 'arg', key: 'database', secret: false, required: true, valueType: 'path', example: '/home/me/data/app.db',
            label: text('Database file', 'Archivo de base de datos'),
        }],
        docsUrl: 'https://github.com/modelcontextprotocol/servers-archived/tree/main/src/sqlite',
        note: text('A reference server, archived upstream: it still works but gets no updates.', 'Un servidor de referencia archivado: funciona, pero ya no recibe actualizaciones.'),
    },
    {
        id: 'sentry',
        name: 'Sentry',
        publisher: 'Sentry',
        official: true,
        description: text('Issues, events, stack traces and releases of your Sentry organisation.', 'Issues, eventos, trazas y versiones de tu organización de Sentry.'),
        category: 'code',
        monogram: 'SE',
        transport: 'stdio',
        command: 'npx',
        args: ['@sentry/mcp-server@latest'],
        runtime: 'node',
        inputs: [{
            kind: 'env', key: 'SENTRY_ACCESS_TOKEN', secret: true, required: true, valueType: 'text', example: 'sntryu_...',
            label: text('User auth token', 'Token de usuario'),
            hint: text('From Sentry, User settings, Auth tokens.', 'En Sentry, ajustes de usuario, Auth tokens.'),
        }, {
            kind: 'env', key: 'SENTRY_HOST', secret: false, required: false, valueType: 'text', example: 'sentry.example.com',
            label: text('Self-hosted host', 'Host propio'),
            hint: text('Only for a self-hosted Sentry; leave empty for sentry.io.', 'Solo para un Sentry propio; déjalo vacío para sentry.io.'),
        }],
        docsUrl: 'https://github.com/getsentry/sentry-mcp',
    },
    {
        id: 'linear',
        name: 'Linear',
        publisher: 'Linear',
        official: true,
        description: text('Find, create and update Linear issues, projects and comments.', 'Busca, crea y actualiza issues, proyectos y comentarios de Linear.'),
        category: 'productivity',
        monogram: 'LI',
        transport: 'http',
        url: 'https://mcp.linear.app/mcp',
        runtime: 'none',
        inputs: [{
            kind: 'token', key: 'token', secret: true, required: true, valueType: 'text', example: 'lin_api_...',
            label: text('API key', 'Clave de API'),
            hint: text('From Linear, Settings, Security and access, Personal API keys. A key with only Read permission keeps it read-only.', 'En Linear, Settings, Security and access, Personal API keys. Una clave solo de lectura lo deja en solo lectura.'),
        }],
        docsUrl: 'https://linear.app/docs/mcp',
    },
    {
        id: 'notion',
        name: 'Notion',
        publisher: 'Notion',
        official: true,
        description: text('Search, read and edit the Notion pages and databases shared with an integration.', 'Busca, lee y edita las páginas y bases de datos de Notion compartidas con una integración.'),
        category: 'productivity',
        monogram: 'NO',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@notionhq/notion-mcp-server'],
        runtime: 'node',
        inputs: [{
            kind: 'env', key: 'NOTION_TOKEN', secret: true, required: true, valueType: 'text', example: 'ntn_...',
            label: text('Integration secret', 'Secreto de la integración'),
            hint: text('Create an internal integration at notion.so/profile/integrations and share the pages with it.', 'Crea una integración interna en notion.so/profile/integrations y comparte las páginas con ella.'),
        }],
        docsUrl: 'https://github.com/makenotion/notion-mcp-server',
    },
    {
        id: 'figma',
        name: 'Figma Dev Mode',
        publisher: 'Figma',
        official: true,
        description: text('Design context from the open Figma file: frames, variables, components and code hints.', 'Contexto de diseño del archivo abierto en Figma: marcos, variables, componentes y pistas de código.'),
        category: 'design',
        monogram: 'FI',
        transport: 'http',
        url: 'http://127.0.0.1:3845/mcp',
        runtime: 'app',
        inputs: [],
        docsUrl: 'https://developers.figma.com/docs/figma-mcp-server/local-server-installation',
        note: text('Runs inside the Figma desktop app: turn on "Enable desktop MCP server" in Dev Mode first.', 'Se ejecuta dentro de la aplicación de escritorio de Figma: activa antes "Enable desktop MCP server" en Dev Mode.'),
    },
    {
        id: 'brave-search',
        name: 'Brave Search',
        publisher: 'Brave',
        official: true,
        description: text('Web, news, image and local search through the Brave Search API.', 'Búsqueda web, de noticias, imágenes y lugares con la API de Brave Search.'),
        category: 'search',
        monogram: 'BR',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@brave/brave-search-mcp-server', '--transport', 'stdio'],
        runtime: 'node',
        inputs: [{
            kind: 'env', key: 'BRAVE_API_KEY', secret: true, required: true, valueType: 'text',
            label: text('API key', 'Clave de API'),
            hint: text('From brave.com/search/api (a free plan exists).', 'En brave.com/search/api (hay un plan gratuito).'),
        }],
        docsUrl: 'https://github.com/brave/brave-search-mcp-server',
    },
];

export function catalogEntry(id: string): McpCatalogEntry | undefined {
    return MCP_CATALOG.find((entry) => entry.id === id);
}

/** Entries matching a free-text query (name, publisher, description, package) and, optionally, a category. */
export function searchCatalog(query: string, category: McpCatalogCategory | null = null, entries: readonly McpCatalogEntry[] = MCP_CATALOG): McpCatalogEntry[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((entry) => {
        if (category && entry.category !== category) {
            return false;
        }
        const haystack = [entry.name, entry.publisher, entry.id, entry.description.en, entry.description.es, entry.command ?? '', ...(entry.args ?? []), entry.url ?? ''].join(' ').toLowerCase();
        return words.every((word) => haystack.includes(word));
    });
}

/** A server ready for the host's form: the catalogue entry with the person's values filled in. */
export interface McpServerDraft {
    readonly name: string;
    readonly transport: 'stdio' | 'http';
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    /** Environment variables by name; values of secret ones go to the host's secret store. */
    readonly env: Readonly<Record<string, string>>;
    readonly token?: string;
}

export interface ResolvedCatalogEntry {
    readonly draft: McpServerDraft;
    /** Keys of required inputs left empty. */
    readonly missing: readonly string[];
}

/**
 * Fills an entry's inputs: `arg` values replace `${key}` in the arguments,
 * `env` values become environment variables (an empty optional one is left
 * out), the `token` becomes the bearer token. Unfilled required inputs are
 * reported, never guessed.
 */
export function resolveCatalogEntry(entry: McpCatalogEntry, values: Readonly<Record<string, string>>): ResolvedCatalogEntry {
    const missing: string[] = [];
    const env: Record<string, string> = {};
    let token: string | undefined;
    for (const input of entry.inputs) {
        const value = (values[input.key] ?? '').trim();
        if (!value) {
            if (input.required) {
                missing.push(input.key);
            }
            continue;
        }
        if (input.kind === 'env') {
            env[input.key] = value;
        } else if (input.kind === 'token') {
            token = value;
        }
    }
    const args = (entry.args ?? []).map((arg) => arg.replace(/\$\{([a-zA-Z0-9_-]+)\}/g, (match, key: string) => {
        const input = entry.inputs.find((candidate) => candidate.kind === 'arg' && candidate.key === key);
        return input ? (values[key] ?? '').trim() : match;
    }));
    return {
        draft: {
            name: entry.name,
            transport: entry.transport,
            command: entry.command ?? '',
            args,
            url: entry.url ?? '',
            env,
            ...(token !== undefined ? { token } : {}),
        },
        missing,
    };
}

/** The keys of the `${key}` placeholders an argument list still has. */
export function argPlaceholders(args: readonly string[]): string[] {
    return [...new Set(args.flatMap((arg) => [...arg.matchAll(/\$\{([a-zA-Z0-9_-]+)\}/g)].map((match) => match[1] ?? '')))];
}
