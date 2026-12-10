import { describe, expect, it } from 'vitest';
import { HelpScoutCliError } from './errors.js';
import { routeConversations, routeCustomers } from './v3-routing.js';

describe('routeConversations', () => {
  it('sends typed-only filters to List v3 with v3 wire names', () => {
    expect(
      routeConversations({
        mailbox: '269048',
        status: 'open',
        tag: 'billing,refund',
        assignedTo: '320911',
        createdSince: '2026-12-01T00:00:00.000Z',
        sortField: 'modifiedAt',
        sortOrder: 'asc',
        embed: 'threads',
      })
    ).toEqual({
      path: '/conversations',
      params: {
        inboxId: '269048',
        status: 'open',
        tag: 'billing,refund',
        assignedId: '320911',
        createdSince: '2026-12-01T00:00:00Z',
        sortField: 'modifiedAt',
        sortOrder: 'asc',
        embed: 'threads',
      },
    });
  });

  it('looks up a ticket number on List v3 (one rate-limit unit, not a search)', () => {
    expect(routeConversations({ number: 27146, status: 'all' })).toEqual({
      path: '/conversations',
      params: { number: 27146, status: 'all' },
    });
  });

  it('routes a query to Search v3 and folds every typed filter into it', () => {
    const route = routeConversations({
      query: 'refund',
      status: 'closed',
      mailbox: '269048',
      tag: 'billing',
      assignedTo: '320911',
      sortField: 'createdAt',
    });
    expect(route.path).toBe('/conversations/search');
    expect(route.params).toEqual({
      query:
        '(subject:"refund" OR body:"refund") AND status:closed AND inboxId:269048 AND tag:billing AND assignedId:320911',
      sortField: 'createdAt',
    });
  });

  it('defaults Search to active, matching List and the retired v2 endpoint', () => {
    expect(routeConversations({ query: 'subject:refund' }).params.query).toBe(
      'subject:refund AND status:active'
    );
  });

  it("respects a status clause in the caller's own query instead of adding active", () => {
    expect(routeConversations({ query: 'status:closed subject:refund' }).params.query).toBe(
      'status:closed AND subject:refund'
    );
  });

  it('maps status all to no clause and open to active-or-pending', () => {
    expect(routeConversations({ query: 'subject:x', status: 'all' }).params.query).toBe(
      'subject:x'
    );
    expect(routeConversations({ query: 'subject:x', status: 'open' }).params.query).toBe(
      'subject:x AND status:(active OR pending)'
    );
  });

  it('parenthesizes an OR query before AND-ing scope onto it (v3 has no precedence)', () => {
    expect(routeConversations({ query: 'tag:a OR tag:b', status: 'pending' }).params.query).toBe(
      '(tag:a OR tag:b) AND status:pending'
    );
  });

  it('routes an upper date bound to Search, since List only has "since" filters', () => {
    const route = routeConversations({
      status: 'all',
      createdSince: '2026-12-01T00:00:00Z',
      createdBefore: '2026-12-08T00:00:00Z',
      modifiedBefore: '2026-12-09T00:00:00Z',
    });
    expect(route).toEqual({
      path: '/conversations/search',
      params: {
        query:
          'createdAt:[2026-12-01T00:00:00Z TO 2026-12-08T00:00:00Z] AND modifiedAt:[* TO 2026-12-09T00:00:00Z]',
      },
    });
  });

  it('rejects an unknown status locally', () => {
    expect(() => routeConversations({ status: 'resolved' })).toThrow(HelpScoutCliError);
  });
});

describe('routeCustomers', () => {
  it('sends typed-only filters to List v3', () => {
    expect(
      routeCustomers({
        firstName: 'Ada',
        email: 'ada@example.com',
        modifiedSince: '2026-12-01T00:00:00Z',
      })
    ).toEqual({
      path: '/customers',
      params: {
        firstName: 'Ada',
        email: 'ada@example.com',
        modifiedSince: '2026-12-01T00:00:00Z',
      },
    });
  });

  it('routes a query to Search Customers v3 with typed filters folded in', () => {
    expect(routeCustomers({ query: 'ada@example.com', lastName: 'Van Halen' })).toEqual({
      path: '/customers/search',
      params: { query: 'email:ada@example.com AND lastName:"Van Halen"' },
    });
  });

  it('gives an upper-bound-only date range the lower bound customer search requires', () => {
    expect(routeCustomers({ createdBefore: '2026-01-01T00:00:00Z' }).params).toEqual({
      query: 'createdAt:[1970-01-01T00:00:00Z TO 2026-01-01T00:00:00Z]',
    });
  });
});
