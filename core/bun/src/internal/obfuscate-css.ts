export interface CssManifest {
  classes: Record<string, string>;
  vars: Record<string, string>;
  keyframes: Record<string, string>;
}

export interface CssObfuscationMap {
  readonly classes: ReadonlyMap<string, string>;
  readonly vars: ReadonlyMap<string, string>;
  readonly keyframes: ReadonlyMap<string, string>;
  readonly hasAny: boolean;
  toManifest(): CssManifest;
}

export interface CssObfuscator {
  collectCss(css: string): void;
  collectStyleAttr(style: string): void;
  collectJs(js: string): void;
  collectHtmlClasses(classAttr: string): void;
  finalize(): CssObfuscationMap;
}

type CssTokenType =
  'string' | 'url' | 'hash' | 'at' | 'number' | 'ident' | 'punct';

interface CssToken {
  readonly type: CssTokenType;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

type CssWalkMode = 'rules' | 'declarations' | 'keyframes';

interface CssSite {
  readonly kind: 'class' | 'var' | 'keyframe' | 'anim';
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

interface SelectorClassSite {
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

type JsSite =
  | {
      readonly kind: 'selector';
      readonly start: number;
      readonly end: number;
      readonly value: string;
      readonly classes: readonly SelectorClassSite[];
    }
  | {
      readonly kind: 'className' | 'classList' | 'var';
      readonly start: number;
      readonly end: number;
      readonly value: string;
    };

type JsTokenType =
  | 'string'
  | 'template_head'
  | 'template_end'
  | 'regex'
  | 'number'
  | 'ident'
  | 'punct';

interface JsToken {
  readonly type: JsTokenType;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface ObfuscatorCache {
  readonly css: ReadonlyMap<string, readonly CssSite[]>;
  readonly styleAttr: ReadonlyMap<string, readonly CssSite[]>;
  readonly js: ReadonlyMap<string, readonly JsSite[]>;
  readonly rewrittenJs: Map<string, string>;
}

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

const mapCaches = new WeakMap<CssObfuscationMap, ObfuscatorCache>();

function isWs(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isAlpha(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
}

function isCssIdentStart(c: number): boolean {
  return isAlpha(c) || c === 95 || c >= 0x80;
}

function isCssIdentCont(c: number): boolean {
  return isAlpha(c) || isDigit(c) || c === 95 || c === 45 || c >= 0x80;
}

function isJsIdentStart(c: number): boolean {
  return isAlpha(c) || c === 95 || c === 36 || c >= 0x80;
}

function scanCssIdentTail(source: string, i: number, len: number): number {
  while (i < len) {
    const c = source.charCodeAt(i);
    if (c === 92) {
      if (i + 1 < len) i += 2;
      else break;
    } else if (isCssIdentCont(c)) {
      i++;
    } else {
      break;
    }
  }
  return i;
}

function matchAt(regex: RegExp, source: string, index: number): string | null {
  regex.lastIndex = index;
  return regex.exec(source)?.[0] ?? null;
}

function encodeIdentifier(index: number): string {
  let n = index;
  let out = firstIdentChars.charAt(n % firstIdentChars.length);
  n = Math.floor(n / firstIdentChars.length);
  while (n > 0) {
    n -= 1;
    out += nextIdentChars.charAt(n % nextIdentChars.length);
    n = Math.floor(n / nextIdentChars.length);
  }
  return out;
}

function compareByFrequency(
  [leftName, leftCount]: readonly [string, number],
  [rightName, rightCount]: readonly [string, number],
): number {
  return (
    rightCount - leftCount ||
    (leftName < rightName ? -1
    : leftName > rightName ? 1
    : 0)
  );
}

function assignShortNames(
  counts: ReadonlyMap<string, number>,
  {
    prefix = '',
    reserved = new Set<string>(),
  }: { prefix?: string; reserved?: ReadonlySet<string> } = {},
): Map<string, string> {
  const mapping = new Map<string, string>();
  let next = 0;
  for (const [name] of [...counts.entries()].sort(compareByFrequency)) {
    let short: string;
    do {
      short = prefix + encodeIdentifier(next++);
    } while (reserved.has(short));
    mapping.set(name, short);
  }
  return mapping;
}

function sortedObject(
  map: ReadonlyMap<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [...map.keys()].sort()) {
    const value = map.get(key);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function applyReplacements(
  source: string,
  replacements: Replacement[],
): string {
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

function tokenizeCss(source: string): CssToken[] {
  const tokens: CssToken[] = [];
  const len = source.length;

  for (let i = 0; i < len;) {
    const c = source.charCodeAt(i);

    if (isWs(c)) {
      i++;
      while (i < len && isWs(source.charCodeAt(i))) i++;
      continue;
    }

    if (c === 47 && i + 1 < len && source.charCodeAt(i + 1) === 42) {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? len : close + 2;
      continue;
    }

    if (c === 34 || c === 39) {
      let j = i + 1;
      let closed = false;
      while (j < len) {
        const ch = source.charCodeAt(j);
        if (ch === 92) {
          if (j + 1 >= len) break;
          j += 2;
        } else if (ch === c) {
          j++;
          closed = true;
          break;
        } else {
          j++;
        }
      }
      if (closed) {
        tokens.push({ type: 'string', raw: '', start: i, end: j });
        i = j;
        continue;
      }
    }

    if (
      (c === 117 || c === 85) &&
      i + 3 < len &&
      (source.charCodeAt(i + 1) === 114 || source.charCodeAt(i + 1) === 82) &&
      (source.charCodeAt(i + 2) === 108 || source.charCodeAt(i + 2) === 76) &&
      source.charCodeAt(i + 3) === 40
    ) {
      let j = i + 4;
      while (j < len && isWs(source.charCodeAt(j))) j++;
      if (
        j < len &&
        source.charCodeAt(j) !== 34 &&
        source.charCodeAt(j) !== 39
      ) {
        let closed = false;
        while (j < len) {
          const ch = source.charCodeAt(j);
          if (ch === 92) {
            if (j + 1 >= len) break;
            j += 2;
          } else if (ch === 41) {
            j++;
            closed = true;
            break;
          } else {
            j++;
          }
        }
        if (closed) {
          tokens.push({ type: 'url', raw: '', start: i, end: j });
          i = j;
          continue;
        }
      }
    }

    if (c === 35) {
      const j = scanCssIdentTail(source, i + 1, len);
      if (j > i + 1) {
        tokens.push({ type: 'hash', raw: '', start: i, end: j });
        i = j;
        continue;
      }
    }

    if (c === 64) {
      let j = i + 1;
      if (j < len && source.charCodeAt(j) === 45) j++;
      if (j < len) {
        const ch = source.charCodeAt(j);
        let valid = false;
        if (ch === 92 && j + 1 < len) {
          j += 2;
          valid = true;
        } else if (isCssIdentStart(ch)) {
          j++;
          valid = true;
        }
        if (valid) {
          j = scanCssIdentTail(source, j, len);
          tokens.push({
            type: 'at',
            raw: source.slice(i, j),
            start: i,
            end: j,
          });
          i = j;
          continue;
        }
      }
    }

    if (isDigit(c) || c === 46 || c === 43 || c === 45) {
      let j = c === 43 || c === 45 ? i + 1 : i;
      let matchedNumber = false;
      if (j < len && isDigit(source.charCodeAt(j))) {
        matchedNumber = true;
        j++;
        while (j < len && isDigit(source.charCodeAt(j))) j++;
        if (
          j + 1 < len &&
          source.charCodeAt(j) === 46 &&
          isDigit(source.charCodeAt(j + 1))
        ) {
          j += 2;
          while (j < len && isDigit(source.charCodeAt(j))) j++;
        }
      } else if (
        j + 1 < len &&
        source.charCodeAt(j) === 46 &&
        isDigit(source.charCodeAt(j + 1))
      ) {
        matchedNumber = true;
        j += 2;
        while (j < len && isDigit(source.charCodeAt(j))) j++;
      }

      if (matchedNumber) {
        if (
          j < len &&
          (source.charCodeAt(j) === 101 || source.charCodeAt(j) === 69)
        ) {
          let k = j + 1;
          if (
            k < len &&
            (source.charCodeAt(k) === 43 || source.charCodeAt(k) === 45)
          )
            k++;
          if (k < len && isDigit(source.charCodeAt(k))) {
            k++;
            while (k < len && isDigit(source.charCodeAt(k))) k++;
            j = k;
          }
        }
        if (j < len) {
          const u = source.charCodeAt(j);
          if (u === 37) {
            j++;
          } else {
            let k = u === 45 ? j + 1 : j;
            if (k < len && isCssIdentStart(source.charCodeAt(k))) {
              k++;
              while (k < len && isCssIdentCont(source.charCodeAt(k))) k++;
              j = k;
            }
          }
        }
        tokens.push({ type: 'number', raw: '', start: i, end: j });
        i = j;
        continue;
      }
    }

    if (c === 45 && i + 1 < len && source.charCodeAt(i + 1) === 45) {
      const j = scanCssIdentTail(source, i + 2, len);
      tokens.push({
        type: 'ident',
        raw: source.slice(i, j),
        start: i,
        end: j,
      });
      i = j;
      continue;
    }

    if (c === 45 || c === 92 || isCssIdentStart(c)) {
      let j = c === 45 ? i + 1 : i;
      if (j < len) {
        const ch = source.charCodeAt(j);
        let valid = false;
        if (ch === 92 && j + 1 < len) {
          j += 2;
          valid = true;
        } else if (isCssIdentStart(ch)) {
          j++;
          valid = true;
        }
        if (valid) {
          j = scanCssIdentTail(source, j, len);
          tokens.push({
            type: 'ident',
            raw: source.slice(i, j),
            start: i,
            end: j,
          });
          i = j;
          continue;
        }
      }
    }

    tokens.push({
      type: 'punct',
      raw: source.slice(i, i + 1),
      start: i,
      end: i + 1,
    });
    i++;
  }

  return tokens;
}

function findMatchingBrace(
  tokens: readonly CssToken[],
  openIndex: number,
  end: number,
): number {
  let depth = 0;
  for (let i = openIndex; i < end; i++) {
    const token = tokens[i];
    if (token === undefined || token.type !== 'punct') continue;
    if (token.raw === '{') depth++;
    else if (token.raw === '}' && --depth === 0) return i;
  }
  return end;
}

function walkCssSelector(
  tokens: readonly CssToken[],
  start: number,
  end: number,
  onClass: (token: CssToken) => void,
): void {
  let bracketDepth = 0;
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token === undefined || token.type !== 'punct') continue;
    if (token.raw === '[') bracketDepth++;
    else if (token.raw === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (bracketDepth === 0 && token.raw === '.') {
      const next = tokens[i + 1];
      if (
        next !== undefined &&
        next.type === 'ident' &&
        next.start === token.end &&
        !preservedClassPattern.test(next.raw)
      )
        onClass(next);
    }
  }
}

function walkCssDeclaration(
  tokens: readonly CssToken[],
  start: number,
  end: number,
  sites: CssSite[],
): void {
  let parenDepth = 0;
  let bracketDepth = 0;
  let colon = -1;
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token === undefined || token.type !== 'punct') continue;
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

  const propToken = start < colon ? tokens[start] : undefined;
  if (propToken === undefined || propToken.type !== 'ident') return;
  if (propToken.raw.startsWith('--')) {
    sites.push({
      kind: 'var',
      raw: propToken.raw,
      start: propToken.start,
      end: propToken.end,
    });
  }

  const isAnimation = animationPropPattern.test(propToken.raw);
  parenDepth = 0;
  let prevSig: CssToken | null = null;
  for (let i = colon + 1; i < end; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.type === 'punct') {
      if (token.raw === '(') parenDepth++;
      else if (token.raw === ')') parenDepth = Math.max(0, parenDepth - 1);
    } else if (token.type === 'ident') {
      if (token.raw.startsWith('--')) {
        sites.push({
          kind: 'var',
          raw: token.raw,
          start: token.start,
          end: token.end,
        });
      } else if (isAnimation && parenDepth === 0 && prevSig?.raw !== '!') {
        sites.push({
          kind: 'anim',
          raw: token.raw,
          start: token.start,
          end: token.end,
        });
      }
    }
    prevSig = token;
  }
}

function walkCssBlock(
  tokens: readonly CssToken[],
  start: number,
  end: number,
  mode: CssWalkMode,
  sites: CssSite[],
): void {
  for (let i = start; i < end;) {
    const first = tokens[i];
    if (first === undefined) break;

    let parenDepth = 0;
    let bracketDepth = 0;
    let stop = end;
    let stopChar = '';
    for (let j = i; j < end; j++) {
      const token = tokens[j];
      if (token === undefined || token.type !== 'punct') continue;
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
      if (first.type === 'at') {
        const atName = first.raw.toLowerCase();
        if (atName === '@keyframes' || atName === '@-webkit-keyframes') {
          const nameToken = i + 1 < stop ? tokens[i + 1] : undefined;
          if (nameToken !== undefined && nameToken.type === 'ident') {
            sites.push({
              kind: 'keyframe',
              raw: nameToken.raw,
              start: nameToken.start,
              end: nameToken.end,
            });
          }
          walkCssBlock(tokens, stop + 1, close, 'keyframes', sites);
        } else {
          const childMode: CssWalkMode =
            atName === '@page' || atName === '@font-face' ?
              'declarations'
            : 'rules';
          walkCssBlock(tokens, stop + 1, close, childMode, sites);
        }
      } else if (mode === 'keyframes') {
        walkCssBlock(tokens, stop + 1, close, 'declarations', sites);
      } else {
        walkCssSelector(tokens, i, stop, (token) => {
          sites.push({
            kind: 'class',
            raw: token.raw,
            start: token.start,
            end: token.end,
          });
        });
        walkCssBlock(tokens, stop + 1, close, 'rules', sites);
      }
      i = close + 1;
      continue;
    }

    if (first.type !== 'at') walkCssDeclaration(tokens, i, stop, sites);
    i = stop + 1;
  }
}

function scanCssSites(source: string, mode: CssWalkMode): CssSite[] {
  const tokens = tokenizeCss(source);
  const sites: CssSite[] = [];
  walkCssBlock(tokens, 0, tokens.length, mode, sites);
  return sites;
}

function canStartRegex(prev: JsToken | null): boolean {
  if (!prev) return true;
  if (prev.type === 'ident') return regexPrecedingKeywords.has(prev.raw);
  if (prev.type === 'punct') {
    return (
      prev.raw !== ')' &&
      prev.raw !== ']' &&
      prev.raw !== '++' &&
      prev.raw !== '--'
    );
  }
  return false;
}

function tokenizeJs(source: string): JsToken[] {
  const tokens: JsToken[] = [];
  const templateBraceStack: number[] = [];
  const len = source.length;
  let braceDepth = 0;
  let prevSig: JsToken | null = null;

  function emit(type: JsTokenType, start: number, end: number): number {
    const token: JsToken = {
      type,
      raw: source.slice(start, end),
      start,
      end,
    };
    tokens.push(token);
    prevSig = token;
    return end;
  }

  for (let i = 0; i < len;) {
    const c = source.charCodeAt(i);
    if (
      isWs(c) ||
      (c === 47 &&
        i + 1 < len &&
        (source.charCodeAt(i + 1) === 47 || source.charCodeAt(i + 1) === 42))
    ) {
      const trivia = matchAt(jsTrivia, source, i);
      if (trivia !== null) {
        i += trivia.length;
        continue;
      }
    }

    if (c === 34 || c === 39) {
      const raw = matchAt(jsString, source, i);
      i = emit('string', i, i + (raw?.length ?? 1));
    } else if (
      c === 96 ||
      (c === 125 &&
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === braceDepth)
    ) {
      if (c === 125) templateBraceStack.pop();
      const part = matchAt(jsTemplatePart, source, i + 1) ?? '';
      if (part.endsWith('${')) templateBraceStack.push(braceDepth);
      i = emit(
        part.endsWith('${') ? 'template_head' : 'template_end',
        i,
        i + 1 + part.length,
      );
    } else if (c === 123) {
      braceDepth++;
      i = emit('punct', i, i + 1);
    } else if (c === 125) {
      braceDepth = Math.max(0, braceDepth - 1);
      i = emit('punct', i, i + 1);
    } else if (c === 47 && canStartRegex(prevSig)) {
      const body = matchAt(jsRegexBody, source, i + 1);
      i = emit('regex', i, i + 1 + (body?.length ?? 0));
    } else if (
      isDigit(c) ||
      (c === 46 && i + 1 < len && isDigit(source.charCodeAt(i + 1)))
    ) {
      const num = matchAt(jsNumber, source, i);
      i = emit('number', i, i + (num?.length ?? 1));
    } else if (isJsIdentStart(c)) {
      const ident = matchAt(jsIdent, source, i);
      i = emit('ident', i, i + (ident?.length ?? 1));
    } else {
      const punct = matchAt(jsPunct, source, i);
      i = emit('punct', i, i + (punct?.length ?? 1));
    }
  }
  return tokens;
}

function decodeJsString(raw: string): string {
  try {
    const parsed: unknown =
      raw.charCodeAt(0) === 34 ?
        JSON.parse(raw)
      : JSON.parse(
          `"${raw.slice(1, -1).replace(/\\.|"/g, (m) =>
            m === '"' ? '\\"'
            : m === "\\'" ? "'"
            : m,
          )}"`,
        );
    return typeof parsed === 'string' ? parsed : raw.slice(1, -1);
  } catch {
    return raw.slice(1, -1);
  }
}

function extractCallArgs(
  tokens: readonly JsToken[],
  openParen: number,
): JsToken[][] {
  const args: JsToken[][] = [];
  let current: JsToken[] = [];
  let depth = 0;
  for (let i = openParen + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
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

function isMemberDot(token: JsToken | undefined): boolean {
  return token?.type === 'punct' && (token.raw === '.' || token.raw === '?.');
}

function findCallOpenParen(
  tokens: readonly JsToken[],
  methodIndex: number,
): number {
  let next = methodIndex + 1;
  const opt = tokens[next];
  if (opt?.type === 'punct' && opt.raw === '?.') next++;
  const paren = tokens[next];
  return paren?.type === 'punct' && paren.raw === '(' ? next : -1;
}

function singleStringArg(arg: readonly JsToken[] | undefined): JsToken | null {
  const first = arg?.[0];
  return arg?.length === 1 && first?.type === 'string' ? first : null;
}

function scanJsSites(source: string): JsSite[] {
  const tokens = tokenizeJs(source);
  const sites: JsSite[] = [];

  for (let i = 0; i < tokens.length; i++) {
    if (!isMemberDot(tokens[i])) continue;
    const member = tokens[i + 1];
    if (member?.type !== 'ident') continue;

    if (selectorMethods.has(member.raw)) {
      const open = findCallOpenParen(tokens, i + 1);
      const arg =
        open !== -1 ? singleStringArg(extractCallArgs(tokens, open)[0]) : null;
      if (arg) {
        const value = decodeJsString(arg.raw);
        const selTokens = tokenizeCss(value);
        const classes: SelectorClassSite[] = [];
        walkCssSelector(selTokens, 0, selTokens.length, (token) => {
          classes.push({
            raw: token.raw,
            start: token.start,
            end: token.end,
          });
        });
        sites.push({
          kind: 'selector',
          start: arg.start,
          end: arg.end,
          value,
          classes,
        });
      }
    } else if (member.raw === 'classList' && isMemberDot(tokens[i + 2])) {
      const method = tokens[i + 3];
      if (method?.type !== 'ident' || !classListMethods.has(method.raw))
        continue;
      const open = findCallOpenParen(tokens, i + 3);
      if (open === -1) continue;
      const args = extractCallArgs(tokens, open);
      const count =
        method.raw === 'add' || method.raw === 'remove' ? args.length
        : method.raw === 'replace' ? Math.min(2, args.length)
        : Math.min(1, args.length);
      for (let k = 0; k < count; k++) {
        const arg = singleStringArg(args[k]);
        if (arg) {
          sites.push({
            kind: 'className',
            start: arg.start,
            end: arg.end,
            value: decodeJsString(arg.raw),
          });
        }
      }
    } else if (member.raw === 'getElementsByClassName') {
      const open = findCallOpenParen(tokens, i + 1);
      const arg =
        open !== -1 ? singleStringArg(extractCallArgs(tokens, open)[0]) : null;
      if (arg) {
        sites.push({
          kind: 'classList',
          start: arg.start,
          end: arg.end,
          value: decodeJsString(arg.raw),
        });
      }
    } else if (cssPropMethods.has(member.raw)) {
      const open = findCallOpenParen(tokens, i + 1);
      const arg =
        open !== -1 ? singleStringArg(extractCallArgs(tokens, open)[0]) : null;
      if (arg) {
        const value = decodeJsString(arg.raw);
        if (value.startsWith('--')) {
          sites.push({
            kind: 'var',
            start: arg.start,
            end: arg.end,
            value,
          });
        }
      }
    }
  }
  return sites;
}

export function createCssObfuscator(): CssObfuscator {
  const classCounts = new Map<string, number>();
  const unmappedHtmlClasses = new Set<string>();
  const varCounts = new Map<string, number>();
  const keyframeDecls = new Map<string, number>();
  const animationIdents: string[] = [];
  const cssSites = new Map<string, readonly CssSite[]>();
  const styleAttrSites = new Map<string, readonly CssSite[]>();
  const jsSites = new Map<string, readonly JsSite[]>();

  function bump(map: Map<string, number>, key: string): void {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  return {
    collectCss(css: string): void {
      let sites = cssSites.get(css);
      if (sites === undefined) {
        sites = scanCssSites(css, 'rules');
        cssSites.set(css, sites);
      }
      for (const site of sites) {
        if (site.kind === 'class') bump(classCounts, site.raw);
        else if (site.kind === 'var') bump(varCounts, site.raw);
        else if (site.kind === 'keyframe') bump(keyframeDecls, site.raw);
        else animationIdents.push(site.raw);
      }
    },

    collectStyleAttr(style: string): void {
      let sites = styleAttrSites.get(style);
      if (sites === undefined) {
        sites = scanCssSites(style, 'declarations');
        styleAttrSites.set(style, sites);
      }
      for (const site of sites) {
        if (site.kind === 'var') bump(varCounts, site.raw);
        else if (site.kind === 'anim') animationIdents.push(site.raw);
      }
    },

    collectJs(js: string): void {
      let sites = jsSites.get(js);
      if (sites === undefined) {
        sites = scanJsSites(js);
        jsSites.set(js, sites);
      }
      for (const site of sites) {
        if (site.kind === 'selector') {
          for (const cls of site.classes) bump(classCounts, cls.raw);
        } else if (site.kind === 'className') {
          if (
            site.value &&
            !/\s/.test(site.value) &&
            !preservedClassPattern.test(site.value)
          )
            bump(classCounts, site.value);
        } else if (site.kind === 'classList') {
          for (const name of site.value.trim().split(/\s+/).filter(Boolean))
            if (!preservedClassPattern.test(name)) bump(classCounts, name);
        } else {
          bump(varCounts, site.value);
        }
      }
    },

    collectHtmlClasses(classAttr: string): void {
      for (const token of classAttr.trim().split(/\s+/).filter(Boolean))
        if (classCounts.has(token)) bump(classCounts, token);
        else unmappedHtmlClasses.add(token);
    },

    finalize(): CssObfuscationMap {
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

      const map: CssObfuscationMap = {
        classes,
        vars,
        keyframes,
        hasAny: classes.size > 0 || vars.size > 0 || keyframes.size > 0,
        toManifest(): CssManifest {
          return {
            classes: sortedObject(classes),
            vars: sortedObject(vars),
            keyframes: sortedObject(keyframes),
          };
        },
      };
      mapCaches.set(map, {
        css: cssSites,
        styleAttr: styleAttrSites,
        js: jsSites,
        rewrittenJs: new Map(),
      });
      return map;
    },
  };
}

function rewriteCssTokens(
  source: string,
  mode: CssWalkMode,
  map: CssObfuscationMap,
): string {
  const cache = mapCaches.get(map);
  const sites =
    (mode === 'rules' ?
      cache?.css.get(source)
    : cache?.styleAttr.get(source)) ?? scanCssSites(source, mode);
  if (sites.length === 0) return source;
  const replacements: Replacement[] = [];
  for (const site of sites) {
    const lookup =
      site.kind === 'class' ? map.classes
      : site.kind === 'var' ? map.vars
      : map.keyframes;
    const next = lookup.get(site.raw);
    if (next !== undefined)
      replacements.push({ start: site.start, end: site.end, text: next });
  }
  return applyReplacements(source, replacements);
}

export function rewriteCss(css: string, map: CssObfuscationMap): string {
  return map.hasAny ? rewriteCssTokens(css, 'rules', map) : css;
}

export function rewriteStyleAttr(
  style: string,
  map: CssObfuscationMap,
): string {
  return map.vars.size > 0 || map.keyframes.size > 0 ?
      rewriteCssTokens(style, 'declarations', map)
    : style;
}

export function rewriteClassAttr(
  classAttr: string,
  map: CssObfuscationMap,
): string {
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

export function rewriteJs(js: string, map: CssObfuscationMap): string {
  if (map.classes.size === 0 && map.vars.size === 0) return js;
  const cache = mapCaches.get(map);
  const cached = cache?.rewrittenJs.get(js);
  if (cached !== undefined) return cached;

  const sites = cache?.js.get(js) ?? scanJsSites(js);
  let result = js;
  if (sites.length > 0) {
    const replacements: Replacement[] = [];
    for (const site of sites) {
      if (site.kind === 'selector') {
        const inner: Replacement[] = [];
        for (const cls of site.classes) {
          const next = map.classes.get(cls.raw);
          if (next !== undefined)
            inner.push({ start: cls.start, end: cls.end, text: next });
        }
        if (inner.length > 0) {
          replacements.push({
            start: site.start,
            end: site.end,
            text: JSON.stringify(applyReplacements(site.value, inner)),
          });
        }
      } else if (site.kind === 'className') {
        const next = map.classes.get(site.value);
        if (next !== undefined) {
          replacements.push({
            start: site.start,
            end: site.end,
            text: JSON.stringify(next),
          });
        }
      } else if (site.kind === 'classList') {
        const next = rewriteClassAttr(site.value, map);
        if (next !== site.value) {
          replacements.push({
            start: site.start,
            end: site.end,
            text: JSON.stringify(next),
          });
        }
      } else {
        const next = map.vars.get(site.value);
        if (next !== undefined) {
          replacements.push({
            start: site.start,
            end: site.end,
            text: JSON.stringify(next),
          });
        }
      }
    }
    result = applyReplacements(js, replacements);
  }
  cache?.rewrittenJs.set(js, result);
  return result;
}
