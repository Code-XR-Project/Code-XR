import type { SettingText } from './settingsText.ts';

/**
 * CI13 (#405): the Settings view in Spanish, keyed by setting key and by
 * category. English lives in the schema itself (shared/settings.ts); the
 * catalogue test fails when a setting has no entry here, or when an entry's
 * option labels do not match the setting's options.
 */

export const SETTING_CATEGORIES_ES: Readonly<Record<string, string>> = {
    Workbench: 'Área de trabajo',
    Editor: 'Editor',
    Outline: 'Esquema',
    Breadcrumbs: 'Rutas de navegación',
    Files: 'Archivos',
    Problems: 'Problemas',
    Application: 'Aplicación',
    Git: 'Git',
    Run: 'Ejecutar',
    Extensions: 'Extensiones',
    Terminal: 'Terminal',
    Agents: 'Agentes',
};

export const SETTINGS_ES: Readonly<Record<string, SettingText>> = {
    'workbench.colorTheme': {
        title: 'Tema de color',
        description: 'Oscuro o claro, o seguir al sistema operativo cuando cambie. Se aplica a todas las ventanas.',
        optionLabels: ['Seguir al sistema operativo', 'Oscuro', 'Claro'],
    },
    'locale': {
        title: 'Idioma de visualización',
        description: 'El idioma de los menús, las vistas y los mensajes del IDE. Automático sigue el idioma del sistema operativo (inglés si el IDE no lo incluye). La ventana se vuelve a cargar para aplicar el cambio. Los mensajes de los análisis y de las extensiones siguen en inglés.',
        optionLabels: ['Automático (el idioma del sistema operativo)', 'English', 'Español'],
    },
    'workbench.welcomeTour': {
        title: 'Visita de bienvenida',
        description: 'En el primer inicio, te da la bienvenida y ofrece una visita guiada por el área de trabajo. Ayuda: Iniciar la visita guiada la abre en cualquier momento.',
    },
    'workbench.startupAnimation': {
        title: 'Animación de inicio',
        description: 'Cuando el IDE abre una carpeta y la analiza en XR, muestra la animación de la ciudad de Code-XR sobre el área de trabajo hasta que la escena esté lista (cualquier tecla o clic la omite).',
    },
    'editor.fontSize': { title: 'Tamaño de fuente', description: 'El tamaño de fuente del editor, en píxeles.' },
    'editor.fontFamily': { title: 'Familia de fuentes', description: 'Las fuentes del editor, como una lista font-family de CSS.' },
    'editor.lineHeight': { title: 'Alto de línea', description: 'El alto de línea en píxeles; 0 lo calcula a partir del tamaño de fuente.' },
    'editor.tabSize': {
        title: 'Tamaño de tabulación',
        description: 'Los espacios que equivalen a una tabulación. Los archivos que ya tienen una sangría conservan la suya mientras Detectar sangría esté activado.',
    },
    'editor.insertSpaces': {
        title: 'Insertar espacios',
        description: 'Tab inserta espacios. La sangría del propio archivo prevalece mientras Detectar sangría esté activado.',
    },
    'editor.detectIndentation': {
        title: 'Detectar sangría',
        description: 'Toma el tamaño de tabulación y el uso de espacios o tabulaciones del contenido de cada archivo.',
    },
    'editor.wordWrap': {
        title: 'Ajuste de línea',
        description: 'Cómo se ajustan las líneas largas.',
        optionLabels: ['Desactivado', 'En el área visible', 'En el área visible o en la regla'],
    },
    'editor.lineNumbers': {
        title: 'Números de línea',
        description: 'Cómo se muestran los números de línea.',
        optionLabels: ['Activados', 'Desactivados', 'Relativos al cursor'],
    },
    'editor.renderWhitespace': { title: 'Representar espacios en blanco', description: 'Qué caracteres de espacio en blanco se dibujan.' },
    'editor.minimap.enabled': { title: 'Minimapa', description: 'Muestra el minimapa junto al editor.' },
    'editor.stickyScroll.enabled': { title: 'Desplazamiento fijo', description: 'Mantiene los ámbitos que contienen el cursor en la parte superior del editor al desplazarse.' },
    'editor.bracketPairColorization.enabled': { title: 'Coloración de pares de corchetes', description: 'Colorea los corchetes que se corresponden según su profundidad.' },
    'editor.cursorBlinking': { title: 'Parpadeo del cursor', description: 'Cómo parpadea el cursor.' },
    'editor.smoothScrolling': { title: 'Desplazamiento suave', description: 'Anima el desplazamiento en el editor.' },
    'editor.accessibilitySupport': {
        title: 'Compatibilidad con la accesibilidad',
        description: 'Optimiza el editor y el terminal para lectores de pantalla. Automático deja que el editor detecte un lector de pantalla; el terminal solo activa su modo de lector de pantalla con Activada.',
        optionLabels: ['Automático (detectar un lector de pantalla)', 'Activada', 'Desactivada'],
    },
    'editor.formatOnSave': {
        title: 'Dar formato al guardar',
        description: 'Da formato al archivo al guardarlo, con el formateador de su lenguaje. Guardar nunca espera a un formateador que falla o se bloquea.',
    },
    'outline.sortBy': {
        title: 'Ordenar por',
        description: 'El orden de los símbolos en la vista Esquema: su posición en el archivo o su nombre.',
        optionLabels: ['Posición en el archivo', 'Nombre'],
    },
    'breadcrumbs.enabled': { title: 'Habilitado', description: 'Muestra las carpetas del archivo y los símbolos alrededor del cursor encima del editor.' },
    'files.autoSave': {
        title: 'Guardado automático',
        description: 'Guarda los cambios sin preguntar: tras un retraso (el valor predeterminado, para que el análisis en vivo de Code-XR siga tus cambios) o cuando el editor pierde el foco. Un archivo que cambió en el disco desde que se abrió nunca se guarda automáticamente: guárdalo tú para decidir. Archivo > Guardado automático lo activa y desactiva.',
        optionLabels: ['Desactivado', 'Tras un retraso', 'Cuando el editor pierde el foco'],
    },
    'files.autoSaveDelay': {
        title: 'Retraso del guardado automático',
        description: 'Milisegundos tras la última edición antes de un guardado automático, cuando Guardado automático es "Tras un retraso".',
    },
    'files.trimTrailingWhitespace': { title: 'Recortar espacios finales', description: 'Elimina los espacios y tabulaciones al final de las líneas al guardar.' },
    'files.insertFinalNewline': { title: 'Insertar línea final', description: 'Termina el archivo con un salto de línea al guardar.' },
    'problems.metrics.showInEditor': {
        title: 'Mostrar métricas en el editor',
        description: 'Tras un análisis, muestra encima de cada función su complejidad, sus líneas de código y sus parámetros, y marca en el margen las funciones que la escena dibuja con complejidad alta o crítica.',
    },
    'problems.metrics.maxComplexity': {
        title: 'Complejidad ciclomática máxima',
        description: 'Una función cuya complejidad ciclomática (CCN) supera este valor es una advertencia en el panel Problemas tras un análisis. 0 desactiva la comprobación.',
    },
    'problems.metrics.maxFunctionLines': {
        title: 'Líneas máximas por función',
        description: 'Una función con más líneas de código (NLOC) que este valor es una advertencia en el panel Problemas. 0 desactiva la comprobación.',
    },
    'problems.metrics.maxParameters': {
        title: 'Parámetros máximos',
        description: 'Una función que recibe más parámetros que este valor es una advertencia en el panel Problemas. 0 desactiva la comprobación.',
    },
    'update.checkOnStartup': {
        title: 'Buscar actualizaciones al iniciar',
        description: 'Al iniciar, el IDE pregunta a GitHub si se ha publicado una versión más reciente de Code-XR IDE y ofrece su página. Desactivado de forma predeterminada: es una llamada de red. Ayuda > Buscar actualizaciones... pregunta una vez, diga lo que diga este ajuste.',
    },
    'agents.claude.remoteControl': {
        title: 'Continuar los chats de Claude Code en claude.ai',
        description: 'Inicia cada chat de Claude Code con Remote Control, para seguirlo desde claude.ai/code o la app móvil de Claude sin pulsar nada. Preguntar (lo predeterminado) pregunta una vez, en el primer chat de Claude Code. El código sigue ejecutándose en este equipo; los mensajes pasan por los servidores de Anthropic. Necesita iniciar sesión con claude.ai. Dejar de compartir en un chat lo termina para ese chat.',
        optionLabels: ['Preguntar una vez', 'Siempre', 'Nunca'],
    },
    'agents.rememberDecisions': {
        title: 'Recordar las respuestas "Siempre"',
        description: 'Cuando respondes a una petición de un agente con Permitir siempre o Rechazar siempre, se recuerda para ese agente y ese tipo de herramienta (editar, ejecutar un comando, descargar...) y no se vuelve a preguntar. Desactivado, esa respuesta vale solo para esa petición, y las recordadas antes se pueden revocar en Conectores > Permisos.',
    },
    'agents.systemNotifications': {
        title: 'Notificaciones del sistema',
        description: 'Cuando un agente termina, falla o necesita tu aprobación mientras la ventana del IDE está en segundo plano, muestra una notificación del sistema operativo (al hacer clic se abre el chat). Las aprobaciones además hacen parpadear la barra de tareas o rebotar el Dock. La notificación dentro del IDE se muestra igualmente.',
    },
    'git.blame.inline': {
        title: 'Blame en línea',
        description: 'Al final de la línea del cursor, muestra quién la cambió por última vez, cuándo y el resumen del commit (de git blame sobre el texto del editor).',
    },
    'run.pythonInterpreter': {
        title: 'Intérprete de Python',
        description: 'Con qué ejecuta Ejecutar archivo actual un archivo .py: un nombre del PATH o una ruta completa (el python de un entorno virtual, por ejemplo). Vacío usa python3, o python en Windows.',
    },
    'run.nodeInterpreter': {
        title: 'Intérprete de Node',
        description: 'Con qué ejecuta Ejecutar archivo actual un archivo .js o .ts: un nombre del PATH o una ruta completa. Vacío usa node (TypeScript necesita Node 22.18 o posterior).',
    },
    'extensions.gallery.serviceUrl': {
        title: 'Registro',
        description: 'El registro Open VSX en el que la vista Extensiones busca e instala: https, o http en este equipo. Cámbialo para usar el registro propio de tu organización.',
    },
    'workbench.colorThemeExtension': {
        title: 'Tema de color de extensión',
        description: 'Un tema de color de una extensión instalada (elígelo con Preferencias: Tema de color). Vacío usa el ajuste Tema de color.',
    },
    'terminal.integrated.fontSize': { title: 'Tamaño de fuente', description: 'El tamaño de fuente del terminal, en píxeles.' },
};
