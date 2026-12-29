const preservedClassPattern = /^g-recaptcha(?:$|-)/;
const firstIdentChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const nextIdentChars = firstIdentChars + '0123456789';
const reservedKeyframes = new Set([
  'alternate',
  'alternate-reverse',
  'auto',
  'backwards',
  'both',
  'ease',
  'ease-in',
  'ease-in-out',
  'ease-out',
  'forwards',
  'from',
  'in',
  'infinite',
  'inherit',
  'initial',
  'linear',
  'none',
  'normal',
  'paused',
  'reverse',
  'revert',
  'revert-layer',
  'running',
  'step-end',
  'step-start',
  'to',
  'unset',
]);
const selectorMethods = new Set([
  'closest',
  'matches',
  'querySelector',
  'querySelectorAll',
]);
const classListMethods = new Set([
  'add',
  'contains',
  'remove',
  'replace',
  'toggle',
]);
const cssPropMethods = new Set([
  'getPropertyValue',
  'removeProperty',
  'setProperty',
]);
const regexPrecedingKeywords = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'in',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);
const animationPropPattern = /^(?:-webkit-)?animation(?:-name)?$/i;

const cssRules = [
  ['ws', /[ \t\n\r\f]+/y],
  ['comment', /\/\*[\s\S]*?(?:\*\/|$)/y],
  ['string', /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/y],
  ['url', /url\([ \t\n\r\f]*(?!['"])(?:\\[\s\S]|[^)\\])*\)/iy],
  ['hash', /#(?:\\[\s\S]|[\w\u0080-\uffff-])+/y],
  [
    'at',
    /@-?(?:\\[\s\S]|[a-zA-Z_\u0080-\uffff])(?:\\[\s\S]|[\w\u0080-\uffff-])*/y,
  ],
  [
    'number',
    /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:%|-?[a-zA-Z_\u0080-\uffff][\w\u0080-\uffff-]*)?/y,
  ],
  [
    'ident',
    /(?:--|-?(?:\\[\s\S]|[a-zA-Z_\u0080-\uffff]))(?:\\[\s\S]|[\w\u0080-\uffff-])*/y,
  ],
];

const jsTrivia = /(?:[ \t\n\r\f]+|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$))+/y;
const jsString = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/y;
const jsTemplatePart = /(?:\\[\s\S]|[^`$\\]|\$(?!\{))*(?:`|\$\{|$)/y;
const jsRegexBody =
  /(?:\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]|[^/\\\r\n[])*\/[a-zA-Z]*/y;
const jsNumber =
  /(?:0[xXbBoO][0-9a-fA-F_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?[\d_]+)?)n?/y;
const jsIdent = /[a-zA-Z_$\u0080-\uffff][\w$\u0080-\uffff]*/y;
const jsPunct =
  /\?\.(?!\d)|===|!==|\.\.\.|>>>|<<=|>>=|\*\*=|&&=|\|\|=|\?\?=|==|!=|<=|>=|&&|\|\||\?\?|\+\+|--|<<|>>|\*\*|=>|[+\-*/%&|^]=/y;

function matchAt(regex, source, index) {
  regex.lastIndex = index;
  return regex.exec(source)?.[0] ?? null;
}

function encodeIdentifier(index) {
  let n = index;
  let out = firstIdentChars[n % firstIdentChars.length];
  n = Math.floor(n / firstIdentChars.length);
  while (n > 0) {
    n -= 1;
    out += nextIdentChars[n % nextIdentChars.length];
    n = Math.floor(n / nextIdentChars.length);
  }
  return out;
}

function compareByFrequency([leftName, leftCount], [rightName, rightCount]) {
  return (
    rightCount - leftCount ||
    (leftName < rightName ? -1
    : leftName > rightName ? 1
    : 0)
  );
}

function assignShortNames(counts, { prefix = '', reserved = new Set() } = {}) {
  const mapping = new Map();
  let next = 0;
  for (const [name] of [...counts.entries()].sort(compareByFrequency)) {
    let short;
    do {
      short = prefix + encodeIdentifier(next++);
    } while (reserved.has(short));
    mapping.set(name, short);
  }
  return mapping;
}

function sortedObject(map) {
  const out = {};
  for (const key of [...map.keys()].sort()) out[key] = map.get(key);
  return out;
}

function applyReplacements(source, replacements) {
  if (replacements.length === 0) return source;
  replacements.sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const { start, end, text } of replacements) {
    out += source.slice(cursor, start) + text;
    cursor = end;
  }
  return out + source.slice(cursor);
}

function tokenizeCss(source) {
  const tokens = [];
  for (let i = 0; i < source.length;) {
    let matched = false;
    for (const [type, regex] of cssRules) {
      const raw = matchAt(regex, source, i);
      if (raw !== null) {
        tokens.push({ type, raw, start: i, end: i + raw.length });
        i += raw.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      tokens.push({ type: 'punct', raw: source[i], start: i, end: i + 1 });
      i++;
    }
  }
  return tokens;
}

function nextSignificant(tokens, index, end) {
  for (let i = index; i < end; i++)
    if (tokens[i].type !== 'ws' && tokens[i].type !== 'comment') return i;
  return -1;
}

function findMatchingBrace(tokens, openIndex, end) {
  let depth = 0;
  for (let i = openIndex; i < end; i++) {
    if (tokens[i].type !== 'punct') continue;
    if (tokens[i].raw === '{') depth++;
    else if (tokens[i].raw === '}' && --depth === 0) return i;
  }
  return end;
}

function walkCssSelector(tokens, start, end, visitors) {
  let bracketDepth = 0;
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token.type !== 'punct') continue;
    if (token.raw === '[') bracketDepth++;
    else if (token.raw === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (
      bracketDepth === 0 &&
      token.raw === '.' &&
      tokens[i + 1]?.type === 'ident' &&
      !preservedClassPattern.test(tokens[i + 1].raw)
    )
      visitors.onClass?.(tokens[i + 1]);
  }
}

function walkCssDeclaration(tokens, start, end, visitors) {
  let parenDepth = 0;
  let bracketDepth = 0;
  let colon = -1;
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token.type !== 'punct') continue;
    if (token.raw === '(') parenDepth++;
    else if (token.raw === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (token.raw === '[') bracketDepth++;
    else if (token.raw === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (token.raw === ':' && parenDepth === 0 && bracketDepth === 0) {
      colon = i;
      break;
    }
  }
  if (colon === -1) return;

  const propIdx = nextSignificant(tokens, start, colon);
  if (propIdx === -1 || tokens[propIdx].type !== 'ident') return;
  const propToken = tokens[propIdx];
  if (propToken.raw.startsWith('--')) visitors.onVar?.(propToken);

  const isAnimation = animationPropPattern.test(propToken.raw);
  parenDepth = 0;
  let prevSig = null;
  for (let i = colon + 1; i < end; i++) {
    const token = tokens[i];
    if (token.type === 'ws' || token.type === 'comment') continue;
    if (token.type === 'punct') {
      if (token.raw === '(') parenDepth++;
      else if (token.raw === ')') parenDepth = Math.max(0, parenDepth - 1);
    } else if (token.type === 'ident') {
      if (token.raw.startsWith('--')) visitors.onVar?.(token);
      else if (isAnimation && parenDepth === 0 && prevSig?.raw !== '!')
        visitors.onAnimationIdent?.(token);
    }
    prevSig = token;
  }
}

function walkCssBlock(tokens, start, end, mode, visitors) {
  for (let i = start; i < end;) {
    i = nextSignificant(tokens, i, end);
    if (i === -1) break;

    let parenDepth = 0;
    let bracketDepth = 0;
    let stop = end;
    let stopChar = '';
    for (let j = i; j < end; j++) {
      const token = tokens[j];
      if (token.type !== 'punct') continue;
      if (token.raw === '(') parenDepth++;
      else if (token.raw === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (token.raw === '[') bracketDepth++;
      else if (token.raw === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (
        parenDepth === 0 &&
        bracketDepth === 0 &&
        (token.raw === '{' || token.raw === ';')
      ) {
        stop = j;
        stopChar = token.raw;
        break;
      }
    }

    if (stopChar === '{') {
      const close = findMatchingBrace(tokens, stop, end);
      const first = tokens[i];
      if (first.type === 'at') {
        const atName = first.raw.toLowerCase();
        if (atName === '@keyframes' || atName === '@-webkit-keyframes') {
          const nameIdx = nextSignificant(tokens, i + 1, stop);
          if (nameIdx !== -1 && tokens[nameIdx].type === 'ident')
            visitors.onKeyframeDecl?.(tokens[nameIdx]);
          walkCssBlock(tokens, stop + 1, close, 'keyframes', visitors);
        } else {
          const childMode =
            atName === '@page' || atName === '@font-face' ?
              'declarations'
            : 'rules';
          walkCssBlock(tokens, stop + 1, close, childMode, visitors);
        }
      } else if (mode === 'keyframes') {
        walkCssBlock(tokens, stop + 1, close, 'declarations', visitors);
      } else {
        walkCssSelector(tokens, i, stop, visitors);
        walkCssBlock(tokens, stop + 1, close, 'rules', visitors);
      }
      i = close + 1;
      continue;
    }

    if (tokens[i].type !== 'at') walkCssDeclaration(tokens, i, stop, visitors);
    i = stop + 1;
  }
}

function canStartRegex(prev) {
  if (!prev) return true;
  if (prev.type === 'ident') return regexPrecedingKeywords.has(prev.raw);
  if (prev.type === 'punct')
    return (
      prev.raw !== ')' &&
      prev.raw !== ']' &&
      prev.raw !== '++' &&
      prev.raw !== '--'
    );
  return false;
}

function tokenizeJs(source) {
  const tokens = [];
  const templateBraceStack = [];
  let braceDepth = 0;
  let prevSig = null;

  function emit(type, start, end) {
    const token = { type, raw: source.slice(start, end), start, end };
    tokens.push(token);
    prevSig = token;
    return end;
  }

  for (let i = 0; i < source.length;) {
    const trivia = matchAt(jsTrivia, source, i);
    if (trivia !== null) {
      i += trivia.length;
      continue;
    }

    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const raw = matchAt(jsString, source, i);
      i = emit('string', i, i + (raw?.length ?? 1));
    } else if (
      ch === '`' ||
      (ch === '}' &&
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === braceDepth)
    ) {
      if (ch === '}') templateBraceStack.pop();
      const part = matchAt(jsTemplatePart, source, i + 1) ?? '';
      if (part.endsWith('${')) templateBraceStack.push(braceDepth);
      i = emit(
        part.endsWith('${') ? 'template_head' : 'template_end',
        i,
        i + 1 + part.length,
      );
    } else if (ch === '{') {
      braceDepth++;
      i = emit('punct', i, i + 1);
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i = emit('punct', i, i + 1);
    } else if (ch === '/' && canStartRegex(prevSig)) {
      const body = matchAt(jsRegexBody, source, i + 1);
      i = emit('regex', i, i + 1 + (body?.length ?? 0));
    } else {
      const num = matchAt(jsNumber, source, i);
      if (num !== null) {
        i = emit('number', i, i + num.length);
        continue;
      }
      const ident = matchAt(jsIdent, source, i);
      if (ident !== null) {
        i = emit('ident', i, i + ident.length);
        continue;
      }
      const punct = matchAt(jsPunct, source, i);
      i = emit('punct', i, i + (punct?.length ?? 1));
    }
  }
  return tokens;
}

function decodeJsString(raw) {
  try {
    if (raw[0] === '"') return JSON.parse(raw);
    return JSON.parse(
      `"${raw.slice(1, -1).replace(/\\.|"/g, (m) =>
        m === '"' ? '\\"'
        : m === "\\'" ? "'"
        : m,
      )}"`,
    );
  } catch {
    return raw.slice(1, -1);
  }
}

function extractCallArgs(tokens, openParen) {
  const args = [];
  let current = [];
  let depth = 0;
  for (let i = openParen + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'punct') {
      if (token.raw === '(' || token.raw === '[' || token.raw === '{') depth++;
      else if (token.raw === ')' || token.raw === ']' || token.raw === '}') {
        if (depth === 0) {
          if (current.length > 0) args.push(current);
          return args;
        }
        depth--;
      } else if (token.raw === ',' && depth === 0) {
        args.push(current);
        current = [];
        continue;
      }
    }
    current.push(token);
  }
  return args;
}

function isMemberDot(token) {
  return token?.type === 'punct' && (token.raw === '.' || token.raw === '?.');
}

function findCallOpenParen(tokens, methodIndex) {
  let next = methodIndex + 1;
  if (tokens[next]?.type === 'punct' && tokens[next].raw === '?.') next++;
  return tokens[next]?.type === 'punct' && tokens[next].raw === '(' ? next : -1;
}

function singleStringArg(arg) {
  return arg && arg.length === 1 && arg[0].type === 'string' ? arg[0] : null;
}

function walkJsHooks(source, visitors) {
  const tokens = tokenizeJs(source);
  for (let i = 0; i < tokens.length; i++) {
    if (!isMemberDot(tokens[i])) continue;
    const member = tokens[i + 1];
    if (member?.type !== 'ident') continue;

    if (selectorMethods.has(member.raw)) {
      const open = findCallOpenParen(tokens, i + 1);
      const arg =
        open !== -1 ? singleStringArg(extractCallArgs(tokens, open)[0]) : null;
      if (arg) visitors.onSelectorString?.(arg, decodeJsString(arg.raw));
    } else if (
      member.raw === 'classList' &&
      isMemberDot(tokens[i + 2]) &&
      tokens[i + 3]?.type === 'ident' &&
      classListMethods.has(tokens[i + 3].raw)
    ) {
      const method = tokens[i + 3].raw;
      const open = findCallOpenParen(tokens, i + 3);
      if (open === -1) continue;
      const args = extractCallArgs(tokens, open);
      const count =
        method === 'add' || method === 'remove' ? args.length
        : method === 'replace' ? Math.min(2, args.length)
        : Math.min(1, args.length);
      for (let k = 0; k < count; k++) {
        const arg = singleStringArg(args[k]);
        if (arg) visitors.onClassNameString?.(arg, decodeJsString(arg.raw));
      }
    } else if (member.raw === 'getElementsByClassName') {
      const open = findCallOpenParen(tokens, i + 1);
      const arg =
        open !== -1 ? singleStringArg(extractCallArgs(tokens, open)[0]) : null;
      if (arg) visitors.onClassListString?.(arg, decodeJsString(arg.raw));
    } else if (cssPropMethods.has(member.raw)) {
      const open = findCallOpenParen(tokens, i + 1);
      const arg =
        open !== -1 ? singleStringArg(extractCallArgs(tokens, open)[0]) : null;
      if (arg) {
        const value = decodeJsString(arg.raw);
        if (value.startsWith('--')) visitors.onVarString?.(arg, value);
      }
    }
  }
}

export function createCssObfuscator() {
  const classCounts = new Map();
  const unmappedHtmlClasses = new Set();
  const varCounts = new Map();
  const keyframeDecls = new Map();
  const animationIdents = [];

  function bump(map, key) {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  return {
    collectCss(css) {
      const tokens = tokenizeCss(css);
      walkCssBlock(tokens, 0, tokens.length, 'rules', {
        onClass: (token) => bump(classCounts, token.raw),
        onVar: (token) => bump(varCounts, token.raw),
        onKeyframeDecl: (token) => bump(keyframeDecls, token.raw),
        onAnimationIdent: (token) => animationIdents.push(token.raw),
      });
    },

    collectStyleAttr(style) {
      const tokens = tokenizeCss(style);
      walkCssBlock(tokens, 0, tokens.length, 'declarations', {
        onVar: (token) => bump(varCounts, token.raw),
        onAnimationIdent: (token) => animationIdents.push(token.raw),
      });
    },

    collectJs(js) {
      walkJsHooks(js, {
        onSelectorString: (_, selector) => {
          const tokens = tokenizeCss(selector);
          walkCssSelector(tokens, 0, tokens.length, {
            onClass: (token) => bump(classCounts, token.raw),
          });
        },
        onClassNameString: (_, name) => {
          if (name && !/\s/.test(name) && !preservedClassPattern.test(name))
            bump(classCounts, name);
        },
        onClassListString: (_, list) => {
          for (const name of list.trim().split(/\s+/).filter(Boolean))
            if (!preservedClassPattern.test(name)) bump(classCounts, name);
        },
        onVarString: (_, name) => bump(varCounts, name),
      });
    },

    collectHtmlClasses(classAttr) {
      for (const token of classAttr.trim().split(/\s+/).filter(Boolean))
        if (classCounts.has(token)) bump(classCounts, token);
        else unmappedHtmlClasses.add(token);
    },

    finalize() {
      const keyframeCounts = new Map(keyframeDecls);
      for (const ident of animationIdents)
        if (keyframeCounts.has(ident)) bump(keyframeCounts, ident);

      const classes = assignShortNames(classCounts, {
        reserved: unmappedHtmlClasses,
      });
      const vars = assignShortNames(varCounts, { prefix: '--' });
      const keyframes = assignShortNames(keyframeCounts, {
        reserved: reservedKeyframes,
      });

      return {
        classes,
        vars,
        keyframes,
        hasAny: classes.size > 0 || vars.size > 0 || keyframes.size > 0,
        toManifest() {
          return {
            classes: sortedObject(classes),
            vars: sortedObject(vars),
            keyframes: sortedObject(keyframes),
          };
        },
      };
    },
  };
}

function rewriteCssTokens(source, mode, map) {
  const tokens = tokenizeCss(source);
  const replacements = [];
  const replaceFrom = (lookup) => (token) => {
    const next = lookup.get(token.raw);
    if (next !== undefined)
      replacements.push({ start: token.start, end: token.end, text: next });
  };
  walkCssBlock(tokens, 0, tokens.length, mode, {
    onClass: replaceFrom(map.classes),
    onVar: replaceFrom(map.vars),
    onKeyframeDecl: replaceFrom(map.keyframes),
    onAnimationIdent: replaceFrom(map.keyframes),
  });
  return applyReplacements(source, replacements);
}

export function rewriteCss(css, map) {
  return map.hasAny ? rewriteCssTokens(css, 'rules', map) : css;
}

export function rewriteStyleAttr(style, map) {
  return map.vars.size > 0 || map.keyframes.size > 0 ?
      rewriteCssTokens(style, 'declarations', map)
    : style;
}

export function rewriteClassAttr(classAttr, map) {
  if (map.classes.size === 0) return classAttr;
  const tokens = classAttr.trim().split(/\s+/).filter(Boolean);
  let changed = false;
  const rewritten = tokens.map((token) => {
    const next = map.classes.get(token);
    if (next === undefined) return token;
    changed = true;
    return next;
  });
  return changed ? rewritten.join(' ') : classAttr;
}

export function rewriteJs(js, map) {
  if (map.classes.size === 0 && map.vars.size === 0) return js;
  const replacements = [];
  const pushJson = (token, value) =>
    replacements.push({
      start: token.start,
      end: token.end,
      text: JSON.stringify(value),
    });

  walkJsHooks(js, {
    onSelectorString: (token, selector) => {
      const tokens = tokenizeCss(selector);
      const inner = [];
      walkCssSelector(tokens, 0, tokens.length, {
        onClass: (classToken) => {
          const next = map.classes.get(classToken.raw);
          if (next !== undefined)
            inner.push({
              start: classToken.start,
              end: classToken.end,
              text: next,
            });
        },
      });
      if (inner.length > 0) pushJson(token, applyReplacements(selector, inner));
    },
    onClassNameString: (token, name) => {
      const next = map.classes.get(name);
      if (next !== undefined) pushJson(token, next);
    },
    onClassListString: (token, list) => {
      const next = rewriteClassAttr(list, map);
      if (next !== list) pushJson(token, next);
    },
    onVarString: (token, name) => {
      const next = map.vars.get(name);
      if (next !== undefined) pushJson(token, next);
    },
  });
  return applyReplacements(js, replacements);
}
