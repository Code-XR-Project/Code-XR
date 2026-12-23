// The conversation with the AI beside the shared screen (#1202): a panel
// attached to the right edge of the main virtual screen, next to the video
// call, where what the person said or typed and what the chat answered stay as
// in any chat: theirs on the right, the chat's on the left, the newest below.
//
// The conversation itself is the server's (the room's `agent-chat` entity,
// core/server/analysis/agentChatLog.ts), so a reload or another page reads the
// same one. What only this page knows comes from CodeXRVoiceRuntime.getState():
// the words being said now, before they are sent, and the message being read.
//
// It takes the place of the voice's pop-ups (live words, "Sent", the answer):
// while the panel can be read from where the person is, they stay away
// (CodeXRVoiceRuntime.setChatInView); otherwise they show as before, so nothing
// is missed. Where the panel goes and when it folds away with the screen belong
// to the virtual screen (setSidePanel).
//
// Everything is drawn in one canvas: any character, wrapped, at the cost of one
// plane. Scrolling is of whoever reads (docs/collaboration/interaction-audit.md).
(function registerCodeXRAgentChatRuntime(root) {
  'use strict';

  let KIND = 'agent-chat';
  let POLL_MS = 250;
  let PIXELS_PER_METRE = 320;
  // Metres on the panel at the screen's default size.
  let EM = 0.16;
  let LINE = 0.215;
  let SMALL_EM = 0.115;
  let HEADER = 0.42;
  let FOOTER = 0.34;
  let MARGIN = 0.14;
  let PADDING = 0.12;
  let BUBBLE_GAP = 0.13;
  // How much of the width a message may take: the rest says whose it is.
  let BUBBLE_SHARE = 0.92;
  let TITLE_EM = [0.21, 0.19, 0.17];
  let CODE_EM = 0.135;
  let CELL_EM = 0.145;
  let CELL_PADDING = 0.08;
  let MIN_COLUMN = 0.45;
  let BUTTON = 0.32;
  let WHEEL_LINES = 3;
  // An unanswered sentence stops saying "is working" after this long.
  let WORKING_MS = 10 * 60 * 1000;
  // Readable: a letter's height in pixels on a page, or as an angle (radians) in a headset.
  let READABLE_PIXELS = 7;
  let READABLE_ANGLE = 0.0061;
  let MONO = '"Cascadia Mono", Consolas, "SF Mono", Menlo, "DejaVu Sans Mono", monospace';
  let FONT = '"Segoe UI", system-ui, -apple-system, "Noto Sans", sans-serif';
  let COLORS = {
    back: '#0b1220', bar: '#111c30', edge: '#22304a', text: '#f1f5f9', muted: '#9fb0c6',
    person: '#1d4f86', agent: '#1e293b', draft: '#16324f', accent: '#38bdf8', button: '#22304a',
    code: '#0b1220', codeText: '#cbe4ff', link: '#7dd3fc', head: '#2b3d5c', line: '#46587a'
  };
  let TEXT = {
    en: {
      title: 'Chat', you: 'You', someone: 'Somebody', ai: 'AI',
      empty: 'What you say or type to {agent}, and its answers, stay here.',
      emptyGuest: 'What is said to the AI, and its answers, will show here.',
      talk: 'Hold V to talk, / to type', talkVr: 'Hold Y or B to talk',
      listening: 'Listening', transcribing: 'Finishing', sending: 'Sending',
      working: '{agent} is working\u2026', next: 'Next ({count})'
    },
    es: {
      title: 'Chat', you: 'T\u00fa', someone: 'Alguien', ai: 'IA',
      empty: 'Aqu\u00ed queda lo que le dices o escribes a {agent} y lo que te responde.',
      emptyGuest: 'Aqu\u00ed se ver\u00e1 lo que se le diga a la IA y lo que responda.',
      talk: 'Mant\u00e9n V para hablar, / para escribir', talkVr: 'Mant\u00e9n Y o B para hablar',
      listening: 'Escuchando', transcribing: 'Terminando', sending: 'Enviando',
      working: '{agent} est\u00e1 trabajando\u2026', next: 'Siguiente ({count})'
    }
  };

  let state = {
    timer: null, client: null, entries: [], receivedAt: 0, active: false, shown: false, inView: false,
    lang: 'en', agent: null, draft: null, readingAt: 0, pending: 0, immersive: false,
    // Metres scrolled from the top; `follow`: the panel keeps up with the newest by itself.
    scroll: 0, follow: true, unseen: false, hovered: false,
    design: null, plane: null, canvas: null, texture: null, view: null, bodies: new Map(), drawnKey: '', draws: 0
  };

  function screen() { return root.CodeXRVirtualScreenRuntime || null; }
  function voice() { return root.CodeXRVoiceRuntime || null; }
  function common() { return root.CodeXRCommonRuntime; }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }

  function say(key, fill) {
    return TEXT[state.lang][key].replace(/\{(\w+)\}/g, function (_match, name) { return String(fill?.[name] ?? ''); });
  }

  // ---- Markdown (pure) -----------------------------------------------------------
  // What the agents write, as they mean it: titles, bold, lists, quotes, code and
  // tables. A message becomes blocks, and the blocks marks to draw at their place.

  let INLINE = new RegExp([
    '\\\\([\\\\`*_{}\\[\\]()#+\\-.!|~>])',                       // 1: an escaped mark
    '(`+)([^\\n]+?)\\2(?!`)',                                     // 3: code
    '!?\\[([^\\]\\n]*)\\]\\([^()\\s]*(?:\\([^()\\s]*\\)[^()\\s]*)?(?: +"[^"\\n]*")?\\)', // 4: a link's words
    '\\*\\*(?=\\S)([^\\n]*?\\S)\\*\\*', '(?<!\\w)__(?=\\S)([^\\n]*?\\S)__(?!\\w)', // 5, 6: bold
    '(?<![\\w*])\\*(?=[^\\s*])([^*\\n]*?[^\\s*])\\*(?![\\w*])', '(?<!\\w)_(?=[^\\s_])([^_\\n]*?[^\\s_])_(?!\\w)', // 7, 8: italic
    '~~(?=\\S)([^\\n]*?\\S)~~', '<br\\s*/?>'                      // 9: struck out; a line break
  ].join('|'), 'g');

  /** A line's pieces: [{ text, bold, italic, code, link, strike }]. */
  function inlineRuns(source, style) {
    let runs = [];
    let from = 0;
    let push = function (text, more) { if (text) { runs.push(Object.assign({}, style, more, { text: text })); } };
    let into = function (text, more) { runs.push.apply(runs, inlineRuns(text, Object.assign({}, style, more))); };
    for (let match of String(source).matchAll(INLINE)) {
      push(source.slice(from, match.index));
      from = match.index + match[0].length;
      if (match[1]) { push(match[1]); }
      else if (match[3]) { push(match[3].trim() || match[3], { code: true }); }
      else if (match[4] !== undefined) { into(match[4], { link: true }); }
      else if (match[5] || match[6]) { into(match[5] || match[6], { bold: true }); }
      else if (match[7] || match[8]) { into(match[7] || match[8], { italic: true }); }
      else if (match[9]) { into(match[9], { strike: true }); }
      else { push(' '); }
    }
    push(source.slice(from));
    return runs;
  }

  function tableCells(line) {
    return line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1').split(/(?<!\\)\|/).map(function (cell) { return cell.trim().replace(/\\\|/g, '|'); });
  }

  /** The alignment of each column when `line` is the dashes under a table's titles, else null. */
  function tableAlignment(line) {
    if (!line || line.indexOf('|') < 0) { return null; }
    let cells = tableCells(line);
    return cells.every(function (cell) { return /^:?-+:?$/.test(cell); }) ? cells.map(function (cell) {
      return cell.slice(-1) !== ':' ? 'left' : cell[0] === ':' ? 'center' : 'right';
    }) : null;
  }

  /** The block one line is by itself. */
  function lineBlock(line) {
    if (!line.trim()) { return { type: 'gap' }; }
    let match = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (match) { return { type: 'title', level: match[1].length, runs: inlineRuns(match[2], { bold: true }) }; }
    if (/^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/.test(line)) { return { type: 'rule' }; }
    match = /^(\s*)([-*+]|\d{1,4}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (match) {
      let mark = match[3] ? (match[3] === ' ' ? '\u2610' : '\u2611') : /\d/.test(match[2]) ? match[2] : '\u2022';
      return { type: 'item', level: Math.min(4, Math.floor(match[1].replace(/\t/g, '    ').length / 2)), mark: mark, runs: inlineRuns(match[4]) };
    }
    match = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (match) { return { type: 'quote', runs: inlineRuns(match[1]) }; }
    return { type: 'text', runs: inlineRuns(line.trim()) };
  }

  /** A Markdown message as blocks; an end that was cut (an open code block or table) reads as far as it goes. */
  function parseMarkdown(markdown) {
    let lines = String(markdown || '').replace(/\r\n?/g, '\n').trim().split('\n');
    let blocks = [];
    for (let i = 0; i < lines.length; i += 1) {
      let fence = /^(\s*)(`{3,}|~{3,})[^`]*$/.exec(lines[i]);
      let align = lines[i].indexOf('|') >= 0 ? tableAlignment(lines[i + 1]) : null;
      if (fence) {
        let code = [];
        for (i += 1; i < lines.length && !(lines[i].trim().indexOf(fence[2]) === 0 && /^[`~]+$/.test(lines[i].trim())); i += 1) {
          code.push(lines[i].replace(/\t/g, '    ').slice(Math.min(fence[1].length, lines[i].search(/\S|$/))));
        }
        blocks.push({ type: 'code', lines: code });
      } else if (align) {
        let rows = [tableCells(lines[i])];
        for (i += 2; i < lines.length && lines[i].indexOf('|') >= 0; i += 1) { rows.push(tableCells(lines[i])); }
        i -= 1;
        blocks.push({ type: 'table', align: align, rows: rows.map(function (row, index) {
          return align.map(function (_way, column) { return inlineRuns(row[column] || '', index ? {} : { bold: true }); });
        }) });
      } else {
        let block = lineBlock(lines[i]);
        if (block.type !== 'gap' || blocks[blocks.length - 1]?.type !== 'gap') { blocks.push(block); }
      }
    }
    return blocks;
  }

  // ---- Where each word goes (pure) -------------------------------------------------
  // `measure(text, style)` is the width of a text; a style is { em, bold, italic, code, ... }.

  /** The words of the runs, each its pieces: a word may change style half way. */
  function wordsOf(runs) {
    let words = [[]];
    runs.forEach(function (run) {
      run.text.split(/( +|\n)/).forEach(function (part) {
        if (part === '\n') { words.push('\n', []); return; }
        if (/^ +$/.test(part)) { words.push([]); return; }
        if (part) { words[words.length - 1].push({ text: part, run: run }); }
      });
    });
    return words.filter(function (word) { return word === '\n' || word.length; });
  }

  /** Lines no wider than `width`: [{ parts: [{ text, x, style }], width }]; a word longer than a line is broken. */
  function wrapRuns(runs, width, measure, em) {
    let styles = new Map();
    let styleOf = function (run) {
      if (!styles.has(run)) { styles.set(run, Object.assign({}, run, { em: run.code ? em * 0.92 : em, text: undefined })); }
      return styles.get(run);
    };
    let lines = [[]];
    let used = 0;
    let widthOfPiece = function (piece) { return measure(piece.text, styleOf(piece.run)); };
    let add = function (piece, wide) { lines[lines.length - 1].push(piece); used += wide; };
    let breakWord = function (piece) {
      let letters = Array.from(piece.text);
      while (letters.length) {
        let fits = 0;
        while (fits < letters.length && used + measure(letters.slice(0, fits + 1).join(''), styleOf(piece.run)) <= width) { fits += 1; }
        if (!fits && used === 0) { fits = 1; }
        if (fits) { let text = letters.splice(0, fits).join(''); add({ text: text, run: piece.run }, measure(text, styleOf(piece.run))); }
        if (letters.length) { lines.push([]); used = 0; }
      }
    };
    wordsOf(runs).forEach(function (word) {
      if (word === '\n') { lines.push([]); used = 0; return; }
      let wide = word.reduce(function (sum, piece) { return sum + widthOfPiece(piece); }, 0);
      let line = lines[lines.length - 1];
      if (line.length) {
        // The space belongs to what is on both sides, or to neither.
        let last = line[line.length - 1].run;
        let space = { text: ' ', run: last === word[0].run ? last : { text: ' ' } };
        let spaceWide = widthOfPiece(space);
        if (used + spaceWide + wide <= width) { add(space, spaceWide); } else { lines.push([]); used = 0; }
      }
      if (used + wide <= width) { word.forEach(function (piece) { add(piece, widthOfPiece(piece)); }); } else { word.forEach(breakWord); }
    });
    return lines.map(function (pieces) {
      let parts = [];
      pieces.forEach(function (piece) {
        let last = parts[parts.length - 1];
        if (last && last.run === piece.run) { last.text += piece.text; } else { parts.push({ text: piece.text, run: piece.run }); }
      });
      let x = 0;
      parts = parts.map(function (part) {
        let style = styleOf(part.run);
        let wide = measure(part.text, style);
        x += wide;
        return { text: part.text, x: x - wide, width: wide, style: style };
      });
      return { parts: parts, width: x };
    });
  }

  function lineHeight(em) { return em * (LINE / EM); }

  /** Puts wrapped lines at `x`, from `y` down; answers where they end. */
  function placeLines(marks, lines, x, y, em, room, align) {
    lines.forEach(function (line, index) {
      let free = align === 'right' ? room - line.width : align === 'center' ? (room - line.width) / 2 : 0;
      line.parts.forEach(function (part) {
        marks.push({ kind: 'text', text: part.text, x: x + free + part.x, y: y + (lineHeight(em) * (index + 0.5)), width: part.width, style: part.style });
      });
    });
    return y + (lines.length * lineHeight(em));
  }

  /** How wide each column is: what it asks for when all fit, else a share that favours the ones with more to say. */
  function columnWidths(asked, least, room) {
    let sum = function (list) { return list.reduce(function (total, value) { return total + value; }, 0); };
    if (sum(asked) <= room) { return asked; }
    if (sum(least) >= room) { return least.map(function (value) { return value * room / sum(least); }); }
    let extra = asked.map(function (value, index) { return value - least[index]; });
    return least.map(function (value, index) { return value + ((room - sum(least)) * extra[index] / sum(extra)); });
  }

  function layoutTable(block, marks, y, width, measure) {
    let count = block.align.length;
    let room = width - (count * 2 * CELL_PADDING);
    // Too many columns to be read side by side: each row by itself, its values under their titles.
    if (room / count < MIN_COLUMN) {
      block.rows.slice(1).forEach(function (row) {
        row.forEach(function (cell, column) {
          y = placeLines(marks, wrapRuns(block.rows[0][column].concat({ text: ': ', bold: true }, cell), width, measure, CELL_EM), 0, y, CELL_EM);
        });
        marks.push({ kind: 'box', x: 0, y: y + 0.04, width: width, height: 0.01, color: 'line' });
        y += 0.09;
      });
      return { y: y, width: width };
    }
    let natural = block.align.map(function (_way, column) {
      return Math.max.apply(null, block.rows.map(function (row) { return Math.max.apply(null, wrapRuns(row[column], Infinity, measure, CELL_EM).map(function (line) { return line.width; })); })) + 0.001;
    });
    let least = block.align.map(function (_way, column) {
      return Math.min(natural[column], Math.max.apply(null, [MIN_COLUMN / 2].concat(block.rows.map(function (row) {
        return Math.max.apply(null, [0].concat(wordsOf(row[column]).map(function (word) { return wrapRuns(word.map(function (piece) { return Object.assign({}, piece.run, { text: piece.text }); }), Infinity, measure, CELL_EM)[0].width + 0.001; })));
      }))));
    });
    let columns = columnWidths(natural, least, room);
    let total = columns.reduce(function (sum, value) { return sum + value + (2 * CELL_PADDING); }, 0);
    let top = y;
    block.rows.forEach(function (row, index) {
      let start = y;
      let head = { kind: 'box', x: 0, y: start, width: total, height: 0, color: 'head' };
      if (!index) { marks.push(head); }
      let x = 0;
      let end = y + CELL_PADDING + lineHeight(CELL_EM);
      row.forEach(function (cell, column) {
        end = Math.max(end, placeLines(marks, wrapRuns(cell, columns[column], measure, CELL_EM), x + CELL_PADDING, start + (CELL_PADDING / 2), CELL_EM, columns[column], block.align[column]) + (CELL_PADDING / 2));
        x += columns[column] + (2 * CELL_PADDING);
      });
      y = end;
      head.height = y - start;
      marks.push({ kind: 'box', x: 0, y: y - 0.005, width: total, height: 0.01, color: 'line' });
    });
    let edge = 0;
    [0].concat(columns).forEach(function (column, index) {
      edge += index ? column + (2 * CELL_PADDING) : 0;
      marks.push({ kind: 'box', x: edge - (index ? 0.01 : 0), y: top, width: 0.01, height: y - top, color: 'line' });
    });
    marks.push({ kind: 'box', x: 0, y: top, width: total, height: 0.01, color: 'line' });
    return { y: y, width: total };
  }

  function layoutCode(block, marks, y, width, measure) {
    let box = { kind: 'box', x: 0, y: y, width: width, height: 0, color: 'code', radius: 0.05 };
    marks.push(box);
    y += 0.07;
    block.lines.forEach(function (line) {
      // Spaces mean something here: they are kept, and a long line goes on below.
      let letters = Array.from(line);
      do {
        let fits = Math.max(1, Math.floor((width - 0.2) / measure('m', { em: CODE_EM, code: true })));
        let text = letters.splice(0, fits).join('');
        marks.push({ kind: 'text', text: text, x: 0.1, y: y + (lineHeight(CODE_EM) / 2), width: 0, style: { em: CODE_EM, code: true, block: true } });
        y += lineHeight(CODE_EM);
      } while (letters.length);
    });
    y += 0.07;
    box.height = y - box.y;
    return { y: y, width: width };
  }

  /** A message's marks, from its own top left corner, and the room they take: { marks, width, height }. */
  function layoutMarkdown(markdown, width, measure) {
    let marks = [];
    let y = 0;
    let widest = 0;
    let place = function (runs, em, x) {
      let lines = wrapRuns(runs, width - x, measure, em);
      y = placeLines(marks, lines, x, y, em);
      lines.forEach(function (line) { widest = Math.max(widest, x + line.width); });
    };
    let took = function (result) { y = result.y; widest = Math.max(widest, result.width); };
    parseMarkdown(markdown).forEach(function (block, index, blocks) {
      let before = blocks[index - 1]?.type;
      if (block.type === 'gap') { y += LINE * 0.45; }
      if (block.type === 'text') { place(block.runs, EM, 0); }
      if (block.type === 'title') {
        if (before && before !== 'gap') { y += LINE * 0.45; }
        place(block.runs, TITLE_EM[Math.min(block.level, 3) - 1], 0);
      }
      if (block.type === 'item') {
        let x = (block.level * 0.12) + Math.max(0.2, measure(block.mark, { em: EM }) + 0.07);
        marks.push({ kind: 'text', text: block.mark, x: block.level * 0.12 + 0.03, y: y + (LINE / 2), width: 0, style: { em: EM } });
        place(block.runs, EM, x);
      }
      if (block.type === 'quote') {
        let top = y;
        place(block.runs.map(function (run) { return Object.assign({ quiet: true }, run); }), EM, 0.16);
        marks.push({ kind: 'box', x: 0.02, y: top, width: 0.03, height: Math.max(LINE, y - top), color: 'line' });
        y = Math.max(y, top + LINE);
      }
      if (block.type === 'rule') { marks.push({ kind: 'box', x: 0, y: y + (LINE / 4), width: width, height: 0.01, color: 'line' }); y += LINE / 2; widest = width; }
      if (block.type === 'code' || block.type === 'table') {
        if (before && before !== 'gap') { y += 0.05; }
        took((block.type === 'code' ? layoutCode : layoutTable)(block, marks, y, width, measure));
        if (blocks[index + 1] && blocks[index + 1].type !== 'gap') { y += 0.05; }
      }
    });
    return { marks: marks, width: widest, height: y };
  }

  /** The words of a person or a notice, as they were typed. */
  function layoutPlain(text, width, measure) {
    let marks = [];
    let lines = wrapRuns([{ text: text }], width, measure, EM);
    let height = placeLines(marks, lines, 0, 0, EM);
    return { marks: marks, width: lines.reduce(function (most, line) { return Math.max(most, line.width); }, 0), height: height };
  }

  /** The bubbles from top to bottom: [{ message, marks, x, y, width, height, label }], and how tall they are together. */
  function layoutMessages(messages, width, measure, known) {
    let most = (width - (2 * MARGIN)) * BUBBLE_SHARE;
    let y = 0;
    let before = null;
    let bubbles = messages.map(function (message) {
      let agent = message.who === 'agent' && !message.status;
      let key = agent + message.text;
      // An answer is laid out once, not every time the person says another word.
      let body = known?.get(key) || (agent ? layoutMarkdown : layoutPlain)(message.text, most - (2 * PADDING), measure);
      known?.set(key, body);
      let label = before && before.who === message.who && before.name === message.name && !message.note ? '' : message.name + (message.note ? ' \u00b7 ' + message.note : '');
      let wide = Math.min(most, body.width + (2 * PADDING));
      let top = y + (label ? 0.18 : 0);
      let bubble = {
        message: message, marks: body.marks, label: label, top: y, y: top, width: wide,
        height: body.height + (2 * PADDING) - 0.04, x: message.who === 'person' ? width - MARGIN - wide : MARGIN
      };
      y = bubble.y + bubble.height + BUBBLE_GAP;
      before = message;
      return bubble;
    });
    return { bubbles: bubbles, height: bubbles.length ? y : 0 };
  }

  /**
   * Where the panel stands while it follows: at the end, but never past the
   * start of the message to read (the one being read aloud, else the newest):
   * a long answer is read from its beginning.
   */
  function followScroll(layout, room, readingAt) {
    let end = Math.max(0, layout.height - room);
    let target = layout.bubbles.find(function (bubble) { return readingAt && bubble.message.at === readingAt; }) || layout.bubbles[layout.bubbles.length - 1];
    return target ? Math.min(end, target.top) : 0;
  }

  /** The buttons of the panel, in metres from its top left corner; only the ones that do something now. */
  function controlsOf(design, now) {
    let y = (HEADER - BUTTON) / 2;
    let right = design.width - 0.08;
    let list = [
      { id: 'down', x: right - BUTTON, y: y, width: BUTTON, height: BUTTON, on: now.canDown },
      { id: 'up', x: right - (2 * BUTTON) - 0.06, y: y, width: BUTTON, height: BUTTON, on: now.canUp }
    ];
    if (now.pending > 0) { list.push({ id: 'next', x: right - (2 * BUTTON) - 1.24, y: y, width: 1.1, height: BUTTON, on: true }); }
    if (now.canType) { list.push({ id: 'type', x: 0, y: design.height - FOOTER, width: design.width, height: FOOTER, on: true }); }
    return list;
  }

  /** Which button a press lands on, by the plane's uv (0,0 bottom left). */
  function controlAt(controls, design, uv) {
    let x = uv.x * design.width;
    let y = (1 - uv.y) * design.height;
    let hit = controls.find(function (control) {
      return control.on && x >= control.x && x <= control.x + control.width && y >= control.y && y <= control.y + control.height;
    });
    return hit ? hit.id : null;
  }

  // ---- What there is to show -------------------------------------------------------

  /** The name this person has in the room: their own sentences say "You". */
  function ownName() {
    let id = state.client?.getState?.().peerId;
    return id ? String(state.client.getParticipant?.(id)?.displayName || '') : '';
  }

  function agentName() {
    let label = state.agent?.label || state.entries.filter(function (entry) { return entry.who === 'agent'; }).pop()?.name || say('ai');
    return label.split(' \u00b7 ')[0];
  }

  /** The last thing said is the person's, or the chat's before its answer. */
  function isWorking() {
    let last = state.entries[state.entries.length - 1];
    return !!last && (last.who === 'person' || !last.final) && Date.now() - state.receivedAt < WORKING_MS;
  }

  function messagesNow() {
    let me = ownName();
    let messages = state.entries.map(function (entry) {
      let person = entry.who === 'person';
      return {
        who: entry.who, at: entry.at, text: entry.text,
        name: person ? (!entry.name ? say('someone') : entry.name === me ? say('you') : entry.name) : String(entry.name || say('ai')).split(' \u00b7 ')[0],
        note: ''
      };
    });
    if (state.draft) {
      messages.push({ who: 'person', at: 0, text: (state.draft.text || '') + '\u2026', name: say('you'), note: say(state.draft.stage), draft: true });
    } else if (isWorking()) {
      messages.push({ who: 'agent', at: 0, text: say('working', { agent: agentName() }), name: agentName(), note: '', status: true });
    }
    return messages;
  }

  // ---- Drawing ----------------------------------------------------------------------

  function roundedBox(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
  }

  // Letters are set at a hundred times their size and drawn back: a font a fraction of a pixel tall is not measured right.
  function setFont(ctx, em, weight, style, family) { ctx.font = (style ? style + ' ' : '') + (weight || 400) + ' ' + (em * 100) + 'px ' + (family || FONT); }

  function setStyle(ctx, style) { setFont(ctx, style.em, style.bold ? 700 : 400, style.italic ? 'italic' : '', style.code ? MONO : FONT); }

  function widthOf(ctx, text) { return ctx.measureText(text).width / 100; }

  function write(ctx, text, x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.01, 0.01);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  function measurer(ctx) {
    let last = '';
    return function (text, style) {
      let key = [style.em, style.bold, style.italic, style.code].join();
      if (key !== last) { setStyle(ctx, style); last = key; }
      return widthOf(ctx, text);
    };
  }

  function drawMark(ctx, mark, color, italic) {
    if (mark.kind === 'box') {
      ctx.fillStyle = COLORS[mark.color];
      if (mark.radius) { roundedBox(ctx, mark.x, mark.y, mark.width, mark.height, mark.radius); ctx.fill(); } else { ctx.fillRect(mark.x, mark.y, mark.width, mark.height); }
      return;
    }
    let style = mark.style;
    if (style.code && !style.block) {
      ctx.fillStyle = COLORS.code;
      roundedBox(ctx, mark.x - 0.02, mark.y - (style.em * 0.62), mark.width + 0.04, style.em * 1.2, 0.03);
      ctx.fill();
    }
    setStyle(ctx, italic ? Object.assign({}, style, { italic: true }) : style);
    ctx.fillStyle = style.code ? COLORS.codeText : style.link ? COLORS.link : style.quiet ? COLORS.muted : color;
    write(ctx, mark.text, mark.x, mark.y);
    if (style.strike) { ctx.fillRect(mark.x, mark.y, mark.width, 0.012); }
  }

  function drawBubble(ctx, bubble) {
    let message = bubble.message;
    let person = message.who === 'person';
    if (bubble.label) {
      setFont(ctx, SMALL_EM, 600);
      ctx.fillStyle = message.draft ? COLORS.accent : COLORS.muted;
      ctx.textAlign = person ? 'right' : 'left';
      write(ctx, bubble.label, person ? bubble.x + bubble.width : bubble.x, bubble.top + 0.08);
      ctx.textAlign = 'left';
    }
    if (!message.status) {
      ctx.fillStyle = message.draft ? COLORS.draft : person ? COLORS.person : COLORS.agent;
      roundedBox(ctx, bubble.x, bubble.y, bubble.width, bubble.height, 0.1);
      ctx.fill();
      let reading = state.readingAt && message.at === state.readingAt;
      if (reading || message.draft) {
        ctx.strokeStyle = COLORS.accent;
        ctx.lineWidth = 0.018;
        ctx.stroke();
      }
    }
    ctx.save();
    ctx.translate(bubble.x + PADDING, bubble.y + PADDING - 0.02);
    let quiet = message.draft || message.status;
    bubble.marks.forEach(function (mark) {
      let top = bubble.y + mark.y;
      if (top > state.scroll + state.design.height || top + (mark.height || 0) < state.scroll - 1) { return; }
      drawMark(ctx, mark, message.status ? COLORS.muted : COLORS.text, quiet);
    });
    ctx.restore();
  }

  function drawButton(ctx, control) {
    ctx.globalAlpha = control.on ? 1 : 0.35;
    ctx.fillStyle = control.id === 'next' || (control.id === 'down' && state.unseen) ? COLORS.accent : COLORS.button;
    roundedBox(ctx, control.x, control.y, control.width, control.height, 0.07);
    ctx.fill();
    ctx.fillStyle = ctx.fillStyle === COLORS.accent ? COLORS.back : COLORS.text;
    let x = control.x + (control.width / 2);
    let y = control.y + (control.height / 2);
    if (control.id === 'next') {
      setFont(ctx, 0.14, 600);
      ctx.textAlign = 'center';
      write(ctx, say('next', { count: state.pending }), x, y);
      ctx.textAlign = 'left';
    } else {
      let way = control.id === 'up' ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x - 0.08, y - (0.05 * way));
      ctx.lineTo(x + 0.08, y - (0.05 * way));
      ctx.lineTo(x, y + (0.06 * way));
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** `text` cut with an ellipsis to `width`, in the font set. */
  function fit(ctx, text, width) {
    let letters = Array.from(text);
    if (widthOf(ctx, text) <= width) { return text; }
    while (letters.length > 1 && widthOf(ctx, letters.join('') + '\u2026') > width) { letters.pop(); }
    return letters.join('') + '\u2026';
  }

  function drawPanel(ctx, design, view) {
    ctx.setTransform(PIXELS_PER_METRE, 0, 0, PIXELS_PER_METRE, 0, 0);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLORS.back;
    ctx.fillRect(0, 0, design.width, design.height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, HEADER, design.width, view.room);
    ctx.clip();
    ctx.translate(0, HEADER + 0.08 - state.scroll);
    view.layout.bubbles.forEach(function (bubble) {
      if (bubble.y + bubble.height > state.scroll - 0.2 && bubble.top < state.scroll + view.room) { drawBubble(ctx, bubble); }
    });
    ctx.restore();
    if (!view.layout.bubbles.length) {
      setFont(ctx, EM);
      ctx.fillStyle = COLORS.muted;
      ctx.save();
      ctx.translate(0.3, HEADER + 0.3);
      layoutPlain(state.agent ? say('empty', { agent: agentName() }) : say('emptyGuest'), design.width - 0.6, measurer(ctx)).marks.forEach(function (mark) { drawMark(ctx, mark, COLORS.muted); });
      ctx.restore();
    }

    ctx.fillStyle = COLORS.bar;
    ctx.fillRect(0, 0, design.width, HEADER);
    if (view.footer) { ctx.fillRect(0, design.height - FOOTER, design.width, FOOTER); }
    ctx.fillStyle = COLORS.edge;
    ctx.fillRect(0, HEADER - 0.01, design.width, 0.01);
    setFont(ctx, 0.16, 600);
    ctx.fillStyle = COLORS.text;
    let buttons = view.controls.filter(function (control) { return control.id !== 'type'; });
    let free = Math.min.apply(null, buttons.map(function (control) { return control.x; })) - MARGIN - 0.1;
    write(ctx, fit(ctx, say('title') + (view.title ? ' \u00b7 ' + view.title : ''), free), MARGIN, HEADER / 2);
    buttons.forEach(function (control) { drawButton(ctx, control); });
    if (view.footer) {
      setFont(ctx, 0.135);
      ctx.fillStyle = COLORS.muted;
      write(ctx, view.footer, MARGIN, design.height - (FOOTER / 2));
    }
    ctx.strokeStyle = COLORS.edge;
    ctx.lineWidth = 0.03;
    ctx.strokeRect(0, 0, design.width, design.height);
  }

  function canScroll(view) {
    let end = Math.max(0, view.layout.height - view.room);
    return { end: end, up: state.scroll > 0.01, down: state.scroll < end - 0.01 };
  }

  /** What is laid out already, without the messages that are gone. */
  function knownBodies(messages) {
    let texts = new Set(messages.map(function (message) { return (message.who === 'agent' && !message.status) + message.text; }));
    state.bodies.forEach(function (_body, key) { if (!texts.has(key)) { state.bodies.delete(key); } });
    return state.bodies;
  }

  /** Draws the panel again if anything on it changed. */
  function render() {
    if (!state.canvas || !state.design) { return; }
    let design = state.design;
    let ctx = state.canvas.getContext('2d');
    let messages = messagesNow();
    let footer = state.agent ? say(state.immersive ? 'talkVr' : 'talk') : '';
    let contentKey = JSON.stringify([state.lang, messages, footer]);
    if (!state.view || state.view.contentKey !== contentKey) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      state.view = { contentKey: contentKey, footer: footer, room: design.height - HEADER - (footer ? FOOTER : 0), layout: layoutMessages(messages, design.width, measurer(ctx), knownBodies(messages)) };
    }
    let view = state.view;
    let limits = canScroll(view);
    state.scroll = state.follow ? followScroll(view.layout, view.room, state.readingAt) : clamp(state.scroll, 0, limits.end);
    limits = canScroll(view);
    if (!limits.down) { state.unseen = false; }
    view.title = agentName();
    view.controls = controlsOf(design, { canUp: limits.up, canDown: limits.down, pending: state.pending, canType: !!footer && !state.immersive });
    let key = [contentKey, state.scroll.toFixed(3), state.readingAt, state.pending, state.unseen, limits.up, limits.down, view.title].join('|');
    if (key === state.drawnKey) { return; }
    state.drawnKey = key;
    state.draws += 1;
    drawPanel(ctx, design, view);
    if (state.texture) { state.texture.needsUpdate = true; }
  }

  // ---- Reading back ------------------------------------------------------------------

  function scrollBy(metres) {
    if (!state.view) { return; }
    let end = canScroll(state.view).end;
    state.scroll = clamp(state.scroll + metres, 0, end);
    // Back at the end, the panel keeps up again.
    state.follow = metres > 0 && state.scroll >= end - 0.01;
    render();
  }

  function press(event) {
    let uv = event?.detail?.intersection?.uv;
    let id = uv && state.view ? controlAt(state.view.controls, state.design, uv) : null;
    if (id === 'up' || id === 'down') { scrollBy((id === 'up' ? -0.7 : 0.7) * state.view.room); }
    if (id === 'next') { voice()?.skipReading?.(); refresh(); }
    if (id === 'type') { voice()?.openCommandBox?.(); }
  }

  /** The wheel over the panel moves the conversation, unless a screen is being dragged with it. */
  function onWheel(event) {
    if (!state.hovered || !state.shown || screen()?.getState?.().dragActive) { return; }
    event.preventDefault();
    scrollBy(Math.sign(event.deltaY || 0) * WHEEL_LINES * LINE);
  }

  // ---- The panel in the scene -----------------------------------------------------------

  function buildPanel(container, design) {
    let T = root.AFRAME.THREE;
    let plane = common().createEntity('a-entity', { id: 'codexrAgentChatPanel' });
    state.canvas = root.document.createElement('canvas');
    state.canvas.width = Math.round(design.width * PIXELS_PER_METRE);
    state.canvas.height = Math.round(design.height * PIXELS_PER_METRE);
    state.texture = new T.CanvasTexture(state.canvas);
    state.texture.colorSpace = T.SRGBColorSpace;
    state.texture.anisotropy = 8;
    // Not tone mapped or lit: the letters keep their contrast.
    let mesh = new T.Mesh(new T.PlaneGeometry(design.width, design.height), new T.MeshBasicMaterial({ map: state.texture, toneMapped: false, fog: false }));
    let mount = function () { plane.setObject3D('mesh', mesh); };
    if (plane.object3D) { mount(); } else { plane.addEventListener('loaded', mount, { once: true }); }
    common().pressable(plane, press, 'codexr-agent-chat');
    plane.addEventListener('mouseenter', function () { state.hovered = true; });
    plane.addEventListener('mouseleave', function () { state.hovered = false; });
    container.appendChild(plane);
    state.plane = plane;
    state.design = { width: design.width, height: design.height };
    state.view = null;
    state.drawnKey = '';
    render();
    return { setShown: function (shown) { design.setInteractive(plane, shown); } };
  }

  /** Whether the person can read the panel from where they are. */
  function readable() {
    let T = root.AFRAME?.THREE;
    let camera = root.document.querySelector('a-scene')?.camera;
    if (!state.shown || !T || !camera || !state.plane?.object3D) { return false; }
    let object = state.plane.object3D;
    let at = object.getWorldPosition(new T.Vector3());
    let size = object.getWorldScale(new T.Vector3());
    let eye = camera.getWorldPosition(new T.Vector3());
    // From behind there is nothing to read.
    let normal = new T.Vector3(0, 0, 1).applyQuaternion(object.getWorldQuaternion(new T.Quaternion()));
    if (eye.clone().sub(at).normalize().dot(normal) < 0.25) { return false; }
    let letter = (EM * size.y) / Math.max(0.01, eye.distanceTo(at));
    if (state.immersive) {
      return letter >= READABLE_ANGLE && at.sub(eye).normalize().dot(camera.getWorldDirection(new T.Vector3())) > 0.75;
    }
    let half = state.design.width * size.x * 0.35;
    let side = new T.Vector3(1, 0, 0).applyQuaternion(object.getWorldQuaternion(new T.Quaternion())).multiplyScalar(half);
    let height = root.document.querySelector('canvas.a-canvas')?.clientHeight || root.innerHeight || 0;
    let pixels = letter * height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    return pixels >= READABLE_PIXELS && [at.clone().sub(side), at.clone().add(side)].every(function (point) {
      let seen = point.project(camera);
      return seen.z < 1 && Math.abs(seen.x) <= 1 && Math.abs(seen.y) <= 1;
    });
  }

  // ---- Following the room and the voice ----------------------------------------------------

  function cleanEntries(list) {
    return (Array.isArray(list) ? list : []).filter(function (entry) { return entry && typeof entry.text === 'string' && entry.text; }).map(function (entry) {
      return { id: String(entry.id || ''), who: entry.who === 'person' ? 'person' : 'agent', name: String(entry.name || ''), text: entry.text, at: Number(entry.at) || 0, final: entry.final !== false };
    });
  }

  function applyEntity(entity) {
    let entries = cleanEntries(entity?.entries);
    let last = entries[entries.length - 1];
    let before = state.entries[state.entries.length - 1];
    if (last && last.id !== before?.id) {
      state.receivedAt = Date.now();
      // Their own sentence takes the person back to the end; somebody who is reading back stays where they are.
      if (last.who === 'person' && last.name === ownName()) { state.follow = true; }
      if (!state.follow) { state.unseen = true; }
    }
    state.entries = entries;
    refresh();
  }

  function connect() {
    let client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (!client || client === state.client || typeof client.registerEntityRuntime !== 'function') { return; }
    state.client = client;
    client.registerEntityRuntime({ entityKind: KIND, entityId: 'main', applySharedState: applyEntity });
  }

  /** The person's words that are not in the conversation yet: { stage, text } or null. */
  function draftOf(seen) {
    let stage = seen?.listening ? 'listening' : seen?.transcribing ? 'transcribing' : seen?.sending ? 'sending' : null;
    return stage ? { stage: stage, text: String(seen.draft || '') } : null;
  }

  function refresh() {
    if (!state.timer) { return; }
    connect();
    let seen = voice()?.getState?.() || null;
    let scene = root.document.querySelector('a-scene');
    state.immersive = !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
    state.lang = seen?.lang === 'es' ? 'es' : 'en';
    state.agent = seen?.agent || null;
    state.draft = draftOf(seen);
    state.readingAt = seen?.readingAt || 0;
    state.pending = seen?.pendingReplies || 0;
    if (state.draft && !state.drafting) { state.follow = true; }
    state.drafting = !!state.draft;
    // Beside the video call as soon as there is somebody to talk to; anywhere once something was said.
    let active = !seen?.disabledByHost && (state.entries.length > 0 || !!state.draft || (!!state.agent && !!root.CodeXRAgentFlowRuntime?.representedChat?.()));
    if (active !== state.active) {
      state.active = active;
      screen()?.setSidePanelActive?.(active);
    }
    state.shown = active && !!screen()?.isSidePanelShown?.();
    if (state.shown) { render(); }
    let inView = readable();
    if (inView !== state.inView) {
      state.inView = inView;
      voice()?.setChatInView?.(inView);
    }
  }

  function mount() {
    if (state.timer || !root.document || !root.AFRAME || !screen()?.setSidePanel) { return false; }
    screen().setSidePanel(buildPanel);
    root.addEventListener?.('wheel', onWheel, { passive: false });
    state.timer = root.setInterval(refresh, POLL_MS);
    refresh();
    return true;
  }

  function destroy() {
    root.clearInterval?.(state.timer);
    state.timer = null;
    root.removeEventListener?.('wheel', onWheel);
    state.client?.unregisterEntityRuntime?.(KIND, 'main');
    state.client = null;
    screen()?.setSidePanelActive?.(false);
    screen()?.setSidePanel?.(null);
    voice()?.setChatInView?.(false);
    let mesh = state.plane?.getObject3D?.('mesh');
    mesh?.geometry.dispose();
    mesh?.material.dispose();
    state.texture?.dispose();
    Object.assign(state, { active: false, shown: false, inView: false, plane: null, canvas: null, texture: null, view: null, entries: [], drawnKey: '' });
  }

  root.CodeXRAgentChatRuntime = {
    mount: mount,
    destroy: destroy,
    getState: function () {
      let messages = state.timer ? messagesNow() : [];
      let limits = state.view ? canScroll(state.view) : { up: false, down: false };
      return {
        mounted: !!state.timer, active: state.active, shown: state.shown, inView: state.inView,
        messages: messages.map(function (message) { return { who: message.who, name: message.name, text: message.text, note: message.note, reading: !!state.readingAt && message.at === state.readingAt }; }),
        scroll: state.scroll, follow: state.follow, unseen: state.unseen, canUp: limits.up, canDown: limits.down,
        controls: (state.view?.controls || []).filter(function (control) { return control.on; }).map(function (control) { return control.id; }),
        draws: state.draws
      };
    },
    __testing: {
      state: state, parseMarkdown: parseMarkdown, inlineRuns: inlineRuns, wrapRuns: wrapRuns, columnWidths: columnWidths, layoutMarkdown: layoutMarkdown, layoutMessages: layoutMessages, followScroll: followScroll,
      controlsOf: controlsOf, controlAt: controlAt, cleanEntries: cleanEntries, draftOf: draftOf, press: press
    }
  };

  if (root.document) {
    if (root.document.readyState === 'loading') { root.document.addEventListener('DOMContentLoaded', mount, { once: true }); }
    else { mount(); }
  }
})(typeof window !== 'undefined' ? window : this);
