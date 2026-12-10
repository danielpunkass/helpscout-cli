import { describe, it, expect } from 'vitest';
import {
  anyOfClause,
  conversationBareTerm,
  customerBareTerm,
  tokenizeQuery,
  translateSearchQuery,
} from './search.js';

const conv = (q: string | undefined) => translateSearchQuery(q, conversationBareTerm);
const cust = (q: string | undefined) => translateSearchQuery(q, customerBareTerm);

describe('tokenizeQuery', () => {
  it('keeps quoted, grouped, and ranged field values as one token', () => {
    expect(
      tokenizeQuery(
        'subject:"license key" status:(active OR pending) createdAt:[2026-01-01T00:00:00Z TO *]'
      )
    ).toEqual([
      'subject:"license key"',
      'status:(active OR pending)',
      'createdAt:[2026-01-01T00:00:00Z TO *]',
    ]);
  });

  it('splits parens and bare phrases', () => {
    expect(tokenizeQuery('(refund OR "money back") AND tag:billing')).toEqual([
      '(',
      'refund',
      'OR',
      '"money back"',
      ')',
      'AND',
      'tag:billing',
    ]);
  });
});

describe('translateSearchQuery (conversations)', () => {
  it('returns undefined for an empty query', () => {
    expect(conv(undefined)).toBeUndefined();
    expect(conv('   ')).toBeUndefined();
  });

  it('passes a fielded query through unchanged', () => {
    expect(conv('number:27146')).toBe('number:27146');
    expect(conv('subject:"license key" AND status:closed')).toBe(
      'subject:"license key" AND status:closed'
    );
  });

  it('rewrites a bare word as a subject-or-body clause', () => {
    expect(conv('refund')).toBe('(subject:"refund" OR body:"refund")');
  });

  it('AND-joins adjacent bare words (v2 normalizeSearchQuery behavior)', () => {
    expect(conv('audio latency')).toBe(
      '(subject:"audio" OR body:"audio") AND (subject:"latency" OR body:"latency")'
    );
  });

  it('treats a quoted bare phrase as one term', () => {
    expect(conv('"license key"')).toBe('(subject:"license key" OR body:"license key")');
  });

  it('keeps explicit operators and parens, adding AND only where omitted', () => {
    expect(conv('(refund OR chargeback) tag:billing')).toBe(
      '((subject:"refund" OR body:"refund") OR (subject:"chargeback" OR body:"chargeback")) AND tag:billing'
    );
    expect(conv('status:closed NOT tag:spam')).toBe('status:closed AND NOT tag:spam');
    expect(conv('status:closed AND NOT tag:spam')).toBe('status:closed AND NOT tag:spam');
  });

  it('treats lowercase and/or as search words, like v2', () => {
    expect(conv('salt and pepper')).toBe(
      '(subject:"salt" OR body:"salt") AND (subject:"and" OR body:"and") AND (subject:"pepper" OR body:"pepper")'
    );
  });

  it('renames v2 field names to their v3 spelling', () => {
    expect(conv('mailboxid:269048')).toBe('inboxId:269048');
    expect(conv('customerIds:42 OR replyUserIds:7')).toBe('contactId:42 OR replyFromId:7');
  });

  it('escapes quotes inside a bare phrase', () => {
    expect(conv('"say \\"hi\\""')).toBe('(subject:"say \\"hi\\"" OR body:"say \\"hi\\"")');
  });
});

describe('translateSearchQuery (customers)', () => {
  it('maps a bare email to an email clause', () => {
    expect(cust('ada@example.com')).toBe('email:ada@example.com');
  });

  it('maps a bare phone number to a digits-only phone clause', () => {
    expect(cust('555-555-1212')).toBe('phone:5555551212');
    expect(cust('"+1 (555) 555-1212"')).toBe('phone:15555551212');
  });

  it('maps a bare name to a first-or-last-name clause', () => {
    expect(cust('Lovelace')).toBe('(firstName:Lovelace OR lastName:Lovelace)');
  });
});

describe('anyOfClause', () => {
  it('emits a single clause or an OR group', () => {
    expect(anyOfClause('inboxId', '42')).toBe('inboxId:42');
    expect(anyOfClause('tag', 'a, needs reply', true)).toBe('tag:(a OR "needs reply")');
  });
});
