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
    Analysis: 'Análisis',
    Problems: 'Problemas',
    Application: 'Aplicación',
    Git: 'Git',
    Run: 'Ejecutar',
    Extensions: 'Extensiones',
    Terminal: 'Terminal',
    Agents: 'Agentes',
    Appearance: 'Apariencia',
    Chat: 'Chat',
    Notifications: 'Notificaciones',
    Voice: 'Voz',
    Team: 'Equipo',
    'Agent Flow': 'Agent Flow',
    'AI Data': 'Datos para la IA',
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
        description: 'Abrir en > claude.ai sigue un chat de Claude Code en claude.ai/code y en la app móvil de Claude (Remote Control). Preguntar (lo predeterminado) pregunta la primera vez que lo haces; Siempre inicia cada chat de Claude Code ya compartido, para que esté allí sin pulsar nada; Nunca quita claude.ai de Abrir en. El código sigue ejecutándose en este equipo; los mensajes pasan por los servidores de Anthropic. Necesita iniciar sesión con una cuenta de claude.ai, no una clave de API.',
        optionLabels: ['Preguntar', 'Siempre', 'Nunca'],
    },
    'agents.chatSync.claude': {
        title: 'Sincronizar los chats con Claude Code',
        description: 'Los chats de la carpeta abierta que empiezas en Claude Code (terminal, Claude Desktop) aparecen solos en la lista de chats, y los que empiezas aquí aparecen en claude --resume. Activado de forma predeterminada. Claude Code sigue siendo la fuente de verdad: Code-XR vigila las marcas de tiempo de ~/.claude/projects y pide las conversaciones al propio Claude Code; nada sale de este equipo. Quitar un chat de la lista nunca lo borra en Claude Code.',
    },
    'agents.chatSync.codex': {
        title: 'Sincronizar los chats con Codex',
        description: 'Los chats de la carpeta abierta que empiezas en Codex (CLI, extensión del IDE) aparecen solos en la lista de chats, y los que empiezas aquí aparecen en codex resume. Activado de forma predeterminada; no hace nada hasta que Codex esté instalado y con la sesión iniciada. Codex sigue siendo la fuente de verdad: Code-XR vigila las marcas de tiempo de ~/.codex y pide las conversaciones al propio Codex; nada sale de este equipo. Quitar un chat de la lista nunca lo borra en Codex.',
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
    // #712: apariencia.
    'workbench.accentColor': {
        title: 'Color de acento',
        description: 'El color del anillo de foco, los botones principales, las selecciones y los enlaces. Se aplica a todas las ventanas.',
        optionLabels: ['Azul', 'Verde azulado', 'Verde', 'Ámbar', 'Rosa', 'Grafito'],
    },
    'workbench.density': {
        title: 'Densidad',
        description: 'La altura de las filas y los controles: compacta muestra más en pantalla, amplia da más espacio a cada fila.',
        optionLabels: ['Compacta', 'Cómoda', 'Amplia'],
    },
    'workbench.interfaceSize': {
        title: 'Tamaño de la interfaz',
        description: 'El tamaño del texto de los menús, las vistas y los paneles, en porcentaje. El editor y el terminal mantienen sus propios tamaños de fuente.',
        optionLabels: ['90 %', '100 %', '110 %', '125 %'],
    },
    'workbench.reduceMotion': {
        title: 'Reducir movimiento',
        description: 'Desactiva las transiciones y animaciones del área de trabajo. Seguir al sistema operativo usa su preferencia de reducir movimiento.',
        optionLabels: ['Seguir al sistema operativo', 'Activado', 'Desactivado'],
    },
    'workbench.interfaceFont': {
        title: 'Fuente de la interfaz',
        description: 'Las fuentes de los menús, las vistas y los paneles, como lista font-family de CSS (por ejemplo "IBM Plex Sans", sans-serif). Vacío usa Inter. El editor mantiene Editor: Familia de fuentes.',
    },
    // #713: chat, agentes y notificaciones.
    'chat.fontSize': {
        title: 'Tamaño de fuente',
        description: 'El tamaño de los mensajes de un chat y del cuadro de mensaje, en píxeles (escalado con Tamaño de la interfaz).',
    },
    'chat.sendKey': {
        title: 'Enviar mensajes con',
        description: 'Qué tecla envía un mensaje. Con Entrar, Mayús+Entrar empieza una línea nueva; con Ctrl+Entrar (Cmd+Entrar en macOS), Entrar empieza una línea nueva. Ctrl+Entrar envía en los dos casos.',
        optionLabels: ['Entrar', 'Ctrl+Entrar (Cmd+Entrar en macOS)'],
    },
    'chat.dictationLanguage': {
        title: 'Idioma del dictado',
        description: 'El idioma en el que dictas (el botón del micrófono del cuadro de mensaje, Ctrl+Mayús+Espacio o Cmd+Mayús+Espacio). Automático sigue el idioma de la interfaz del IDE. El dictado se hace en este ordenador con el modelo de voz local de los comandos de voz.',
        optionLabels: ['Automático (idioma de la interfaz)', 'Inglés', 'Español'],
    },
    'chat.toolCalls': {
        title: 'Llamadas a herramientas',
        description: 'Si las tarjetas de las herramientas que usó un agente (lecturas, ediciones, comandos) empiezan abiertas. Automático abre las ediciones, los comandos y los fallos, que son lo que revisas, y pliega el resto. Se aplica a las tarjetas que se dibujen después del cambio.',
        optionLabels: ['Automático (ediciones, comandos y fallos abiertos)', 'Plegadas', 'Abiertas'],
    },
    'chat.collapseFinishedTurns': {
        title: 'Plegar los turnos terminados',
        description: 'Si cada turno terminado de un agente pliega sus pasos (llamadas a herramientas, razonamiento, mensajes intermedios) bajo su cabecera «Ha trabajado», dejando a la vista el mensaje final del agente. Haz clic en la cabecera para abrir o plegar un turno. El turno en curso siempre está abierto.',
    },
    'agents.defaultAgent': {
        title: 'Agente predeterminado',
        description: 'El agente con el que empieza Nuevo chat, por nombre (Claude Code) o id (acp:claude-code). Vacío usa el último que usaste, o si no el primero instalado. Un agente que no está instalado se omite.',
    },
    'notifications.agentSound': {
        title: 'Sonido cuando un agente termina',
        description: 'Reproduce un aviso breve y suave cuando un agente termina, falla o necesita tu aprobación.',
    },
    'notifications.onlyWhenUnfocused': {
        title: 'Solo con la ventana en segundo plano',
        description: 'Reproduce el sonido del agente solo mientras la ventana del IDE no tiene el foco.',
    },
    // #714: voz en la escena XR (compartido con codeXR.voice.* de la extensión).
    'voice.enabled': {
        title: 'Hablar con tu chat de IA',
        description: 'Habla desde las escenas XR con el chat de IA que tengas abierto (una sesión de Claude Code con el plugin de Code-XR, o un chat del IDE Code-XR): el botón de micrófono y el cuadro de texto envían lo que dices a ese chat, y su respuesta vuelve a la escena. Solo aparecen mientras haya un chat así abierto para el proyecto. Desactivado los oculta; nunca se graba nada hasta que pulsas el botón o mantienes V.',
    },
    'voice.language': {
        title: 'Idioma de voz',
        description: 'El idioma en que se reconoce la voz al abrir una escena. Automático mantiene el último idioma elegido en la escena, o si no el del navegador. El selector EN/ES de la escena lo sigue cambiando hasta que se recarga la página.',
        optionLabels: ['Automático (la última elección de la escena, o el idioma del navegador)', 'Inglés', 'Español'],
    },
    'voice.readAloud': {
        title: 'Leer las respuestas en voz alta',
        description: 'Qué lee la voz propia de Code-XR: todo lo que escribe el chat, también mientras trabaja; solo su respuesta final; o nada. En la escena se muestra siempre, y su botón del altavoz sigue activando y desactivando la lectura.',
        optionLabels: ['Todo', 'Solo la respuesta final', 'Nada'],
    },
    // #1013: cómo aparecen las personas en la ciudad del pronóstico (compartido con codeXR.team.authorNames de la extensión).
    'team.authorNames': {
        title: 'Equipo: nombres de las personas',
        description: 'Cómo aparecen las personas de un proyecto en la ciudad del pronóstico del código (la capa Conocimiento, los fantasmas del equipo que reproducen la historia de Git y la visita guiada). Iniciales muestra iniciales y deja que la escena enseñe los nombres si se piden; Nombres muestra los nombres; Anónimo escribe seudónimos (Dev 1, Dev 2...) y ningún mensaje de commit en la carpeta del análisis, así que ningún nombre llega a la escena ni a un invitado de la colaboración. Los correos nunca se muestran. Se aplica desde el siguiente pronóstico.',
        optionLabels: ['Iniciales (nombres si se piden)', 'Nombres', 'Anónimo (seudónimos, no se escribe nada personal)'],
    },
    // #1012: el narrador IA opcional de la visita guiada.
    'team.aiNarrator': {
        title: 'Equipo: narrador IA de la visita guiada',
        description: 'Deja que tu agente de IA (Claude Code o el modelo del editor) reescriba la narración de la visita guiada después de cada pronóstico. Recibe los textos de la visita, rutas de archivos y números, nunca un nombre, un correo ni un mensaje de commit; una parada cuya versión diga algo que el guion no dice se queda con las palabras del guion. Desactivado (por defecto) usa solo el guion.',
    },
    // #1154: cómo empieza Agent Flow (compartido con codeXR.agentFlow.* de la extensión y con /config de Claude Code).
    'agentFlow.realTime': {
        title: 'Agent Flow: tiempo real',
        description: 'Agent Flow reproduce cada paso con la pausa que hizo de verdad el agente. Desactivado, todos los pasos van al mismo ritmo.',
    },
    'agentFlow.speed': {
        title: 'Agent Flow: velocidad',
        description: 'A qué velocidad reproduce Agent Flow al abrirse. 1x es la normal.',
        optionLabels: ['0.5x', '1x', '2x', '4x'],
    },
    'agentFlow.director': {
        title: 'Agent Flow: cámara Director',
        description: 'Abre Agent Flow con el Director activado: la cámara sigue sola a los agentes. Solo en pantallas de escritorio, nunca en unas gafas.',
    },
    'agentFlow.seeThrough': {
        title: 'Agent Flow: vecinos transparentes',
        description: 'Los edificios que rodean a aquel en el que trabaja un agente se vuelven transparentes para no taparlo.',
    },
    'agentFlow.heat': {
        title: 'Agent Flow: calor',
        description: 'Abre Agent Flow con el calor activado: se colorean los archivos que más leen y buscan los agentes.',
    },
    'agentFlow.aiFace': {
        title: 'Agent Flow: videollamada con la IA',
        description: 'Mientras nadie comparte pantalla, la pantalla virtual muestra la cara de la IA, que se mueve al hablar, escuchar y trabajar. Desactivado, la pantalla mantiene su panel de siempre.',
    },
    'agentFlow.aiRobot': {
        title: 'Agent Flow: robot de la IA',
        description: 'El color del robot de la IA en la videollamada. Original mantiene los colores propios del robot, que no tiene ningún participante.',
        optionLabels: ['Original', 'Azul celeste', 'Ámbar', 'Esmeralda', 'Violeta', 'Rosa', 'Pizarra'],
    },
    // #1215: qué puede pedir a Code-XR el chat de IA (compartido con codeXR.agentData.* y con /config de Claude Code).
    'agentData.sceneSelection': {
        title: 'Datos para la IA: lo que seleccionas en la escena',
        description: 'Tu chat de IA puede preguntar a Code-XR qué edificio, función o registro pulsaste por última vez en la escena, para que "este" signifique lo mismo para los dos. Solo pregunta cuando tu pregunta lo necesita. Desactivado, la escena se guarda tus clics.',
    },
    'agentData.agentTurns': {
        title: 'Datos para la IA: qué cambió cada turno del chat',
        description: 'Tu chat de IA puede preguntar a Code-XR qué archivos creó, editó o borró cada uno de sus turnos, con las líneas y funciones, y si pasaron sus pruebas (de Agent Flow). Es un punto de partida: la IA sigue leyendo el código. Desactivado, no se ofrece.',
    },
    'agentData.metrics': {
        title: 'Datos para la IA: métricas y puntos calientes',
        description: 'Tu chat de IA puede pedir a Code-XR los puntos calientes de complejidad del proyecto y las métricas de un archivo o carpeta (líneas, funciones, complejidad), los mismos números con los que se construye la ciudad. Desactivado, no se ofrece.',
    },
    // #1168: compartido con codeXR.analysis.excludedFolders de la extensión y con /config de Claude Code.
    'analysis.excludedFolders': {
        title: 'Carpetas que no se analizan',
        description: 'Carpetas que se saltan todos los análisis, por nombre y estén donde estén, separadas por comas (vendor, docs). Las habituales (node_modules, dist, build y similares) se saltan siempre. Se aplica desde el siguiente análisis.',
    },
};
