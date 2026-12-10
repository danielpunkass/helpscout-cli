// Translates a caller's search query into Help Scout's v3 search syntax.
//
// v2 search (the `query` param of the retired GET /v2/conversations and /v2/customers)
// was forgiving: bare words did full-text matching, adjacent terms were implicitly
// combined, and fields like `mailboxid:` existed. v3 Search (GET /v3/conversations/search,
// GET /v3/customers/search) rejects all of that with a 400 — verified live 2026-12-09:
//   - every value must be `field:value` (a bare word is "a value without a field");
//   - operators are uppercase AND / OR / NOT and must be written explicitly;
//   - v2 field names such as `mailboxid:` and `customer:` are invalid.
//
// translateSearchQuery keeps the old ergonomics while emitting valid v3 syntax:
//   - `field:value` tokens pass through (v2 field names renamed to their v3 spelling);
//   - a bare word or quoted phrase becomes a fielded clause via `bareTerm` (for
//     conversations: `(subject:"x" OR body:"x")`);
//   - an explicit AND is inserted between adjacent operands.
// Operators are case-sensitive (as in v2): a lowercase "and" is a search word.

export type BareTermMapper = (value: string) => string;

const OPERATORS = new Set(['AND', 'OR', 'NOT']);

// v2 → v3 field renames for conversation search (from HS's "Migrating from v2" notes).
// Keys are matched case-insensitively.
const V2_FIELD_RENAMES: Record<string, string> = {
  mailboxid: 'inboxId',
  mailbox: 'inbox',
  customerids: 'contactId',
  replyuserids: 'replyFromId',
};

const FIELD_TOKEN = /^([A-Za-z][A-Za-z0-9_]*):([\s\S]+)$/;

/** Quote a value for a v3 clause unless it is a simple token. */
export function quoteValue(value: string): string {
  if (/^[\w@.+-]+$/.test(value)) {
    return value;
  }
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

/** `field:value`, or `field:(a OR b)` for a comma-separated list. */
export function anyOfClause(field: string, csv: string, quote = false): string {
  const values = csv
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map((v) => (quote ? quoteValue(v) : v));
  return values.length === 1 ? `${field}:${values[0]}` : `${field}:(${values.join(' OR ')})`;
}

export const conversationBareTerm: BareTermMapper = (value) => {
  const quoted = `"${value.replace(/(["\\])/g, '\\$1')}"`;
  return `(subject:${quoted} OR body:${quoted})`;
};

export const customerBareTerm: BareTermMapper = (value) => {
  if (value.includes('@')) {
    return `email:${quoteValue(value)}`;
  }
  if (/^\+?[\d\s().-]{5,}$/.test(value)) {
    return `phone:${value.replace(/\D/g, '')}`;
  }
  const quoted = quoteValue(value);
  return `(firstName:${quoted} OR lastName:${quoted})`;
};

// Index just past the group that opens at s[start] (a quote, paren, or range bracket).
function endOfGroup(s: string, start: number): number {
  const open = s[start];
  if (open === '"') {
    for (let i = start + 1; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '"') return i + 1;
    }
    return s.length;
  }
  if (open === '(') {
    let depth = 0;
    for (let i = start; i < s.length; i++) {
      if (s[i] === '"') {
        i = endOfGroup(s, i) - 1;
      } else if (s[i] === '(') {
        depth++;
      } else if (s[i] === ')' && --depth === 0) {
        return i + 1;
      }
    }
    return s.length;
  }
  const close = open === '[' ? ']' : '}';
  const idx = s.indexOf(close, start);
  return idx === -1 ? s.length : idx + 1;
}

export function tokenizeQuery(query: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < query.length) {
    const c = query[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '(' || c === ')') {
      tokens.push(c);
      i++;
    } else if (c === '"') {
      const end = endOfGroup(query, i);
      tokens.push(query.slice(i, end));
      i = end;
    } else {
      let j = i;
      while (j < query.length && !/\s/.test(query[j]) && query[j] !== '(' && query[j] !== ')') {
        if (query[j] === ':' && '"([{'.includes(query[j + 1] ?? '')) {
          j = endOfGroup(query, j + 1);
          break;
        }
        j++;
      }
      tokens.push(query.slice(i, j));
      i = j;
    }
  }
  return tokens;
}

function translateToken(token: string, bareTerm: BareTermMapper): string {
  const field = FIELD_TOKEN.exec(token);
  if (field) {
    const renamed = V2_FIELD_RENAMES[field[1].toLowerCase()] ?? field[1];
    return `${renamed}:${field[2]}`;
  }
  const phrase =
    token.length >= 2 && token.startsWith('"') && token.endsWith('"')
      ? token.slice(1, -1).replace(/\\(["\\])/g, '$1')
      : token;
  return bareTerm(phrase);
}

/**
 * Rewrite a free-form query into valid v3 search syntax. Returns undefined for an
 * empty query.
 */
export function translateSearchQuery(
  query: string | undefined,
  bareTerm: BareTermMapper
): string | undefined {
  if (!query || !query.trim()) return undefined;

  const isOperand = (t: string) => !OPERATORS.has(t) && t !== '(' && t !== ')';
  const out: string[] = [];
  let prevEndsOperand = false;
  for (const token of tokenizeQuery(query)) {
    const startsOperand = isOperand(token) || token === '(' || token === 'NOT';
    if (prevEndsOperand && startsOperand) {
      out.push('AND');
    }
    out.push(isOperand(token) ? translateToken(token, bareTerm) : token);
    prevEndsOperand = isOperand(token) || token === ')';
  }

  // Join with spaces, but keep parens tight against their contents.
  let result = '';
  for (let k = 0; k < out.length; k++) {
    const piece = out[k];
    const glue = k === 0 || out[k - 1] === '(' || piece === ')' ? '' : ' ';
    result += glue + piece;
  }
  return result;
}
