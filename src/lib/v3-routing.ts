// Routes a caller's conversation/customer filter set to the right v3 endpoint.
//
// Help Scout retires GET /v2/conversations and GET /v2/customers on 2027-03-01. Their
// v3 successors split in two:
//   - List (GET /v3/conversations, /v3/customers): typed filters only, no `query`.
//   - Search (GET /v3/conversations/search, /v3/customers/search): `query` is the ONLY
//     filter; typed filters sent alongside it are a 400.
// So a filter set that needs a query (free text, a `field:` clause, or an upper date
// bound, which List can't express) goes to Search with every typed filter folded into
// the query as a clause. Everything else goes to List, which is cheaper (Search counts
// double against the rate limit) and supports every typed filter directly.

import { parseDateTime } from './dates.js';
import { HelpScoutCliError } from './errors.js';
import {
  CONVERSATION_LIST_PARAMS,
  CONVERSATION_SEARCH_PARAMS,
  CUSTOMER_LIST_PARAMS,
  CUSTOMER_SEARCH_PARAMS,
  buildWireParams,
  type QueryValue,
} from './query-params.js';
import {
  anyOfClause,
  conversationBareTerm,
  customerBareTerm,
  quoteValue,
  tokenizeQuery,
  translateSearchQuery,
} from './search.js';

export interface DateFilters {
  createdSince?: string;
  createdBefore?: string;
  modifiedSince?: string;
  modifiedBefore?: string;
}

export interface ConversationFilters extends DateFilters {
  mailbox?: string;
  status?: string;
  tag?: string;
  assignedTo?: string;
  number?: number;
  query?: string;
  sortField?: string;
  sortOrder?: string;
  embed?: string;
}

export interface CustomerFilters extends DateFilters {
  firstName?: string;
  lastName?: string;
  email?: string;
  query?: string;
}

export interface V3Route {
  path: string;
  params: Record<string, QueryValue>;
}

export const CONVERSATION_STATUSES = ['active', 'all', 'closed', 'open', 'pending', 'spam'];

function joinClauses(clauses: Array<string | undefined>): string {
  const present = clauses.filter((c): c is string => Boolean(c));
  // Parenthesize each clause when combining: v3 operators have no precedence, so an
  // OR inside a caller's query must not leak into the AND chain.
  return present.length === 1
    ? present[0]
    : present.map((c) => (hasTopLevelOperator(c) ? `(${c})` : c)).join(' AND ');
}

// True when an AND/OR sits outside every paren group (and outside quoted or grouped
// field values), i.e. when the clause would bleed into a surrounding AND chain.
function hasTopLevelOperator(clause: string): boolean {
  let depth = 0;
  for (const token of tokenizeQuery(clause)) {
    if (token === '(') depth++;
    else if (token === ')') depth--;
    else if (depth === 0 && (token === 'AND' || token === 'OR')) return true;
  }
  return false;
}

const iso = (date?: string) => (date ? parseDateTime(date) : undefined);

function rangeClause(
  field: string,
  since: string | undefined,
  before: string | undefined,
  lowerDefault = '*'
): string | undefined {
  if (!since && !before) return undefined;
  const lower = since ? parseDateTime(since) : lowerDefault;
  const upper = before ? parseDateTime(before) : '*';
  return `${field}:[${lower} TO ${upper}]`;
}

function statusClause(status: string): string | undefined {
  switch (status) {
    case 'all':
      return undefined;
    case 'open':
      return 'status:(active OR pending)';
    default:
      return `status:${status}`;
  }
}

export function routeConversations(filters: ConversationFilters): V3Route {
  const { status } = filters;
  if (status !== undefined && !CONVERSATION_STATUSES.includes(status)) {
    throw new HelpScoutCliError(
      `Invalid status "${status}". Use one of: ${CONVERSATION_STATUSES.join(', ')}.`,
      400
    );
  }

  const query = translateSearchQuery(filters.query, conversationBareTerm);
  const needsSearch = Boolean(query || filters.createdBefore || filters.modifiedBefore);

  if (!needsSearch) {
    return {
      path: '/conversations',
      params: buildWireParams(
        {
          mailbox: filters.mailbox,
          status,
          tag: filters.tag,
          assignedTo: filters.assignedTo,
          number: filters.number,
          createdSince: iso(filters.createdSince),
          modifiedSince: iso(filters.modifiedSince),
          sortField: filters.sortField,
          sortOrder: filters.sortOrder,
          embed: filters.embed,
        },
        CONVERSATION_LIST_PARAMS
      ),
    };
  }

  // Search has no default status (it returns closed and spam too), while List and the
  // retired v2 endpoint default to active. Keep that default unless the caller chose a
  // status, either explicitly or with a status: clause in their own query.
  const effectiveStatus = status ?? (query && /\bstatus:/.test(query) ? 'all' : 'active');

  return {
    path: '/conversations/search',
    params: buildWireParams(
      {
        query: joinClauses([
          query,
          statusClause(effectiveStatus),
          filters.mailbox ? anyOfClause('inboxId', filters.mailbox) : undefined,
          filters.tag ? anyOfClause('tag', filters.tag, true) : undefined,
          filters.assignedTo ? `assignedId:${filters.assignedTo}` : undefined,
          filters.number !== undefined ? `number:${filters.number}` : undefined,
          rangeClause('createdAt', filters.createdSince, filters.createdBefore),
          rangeClause('modifiedAt', filters.modifiedSince, filters.modifiedBefore),
        ]),
        sortField: filters.sortField,
        sortOrder: filters.sortOrder,
        embed: filters.embed,
      },
      CONVERSATION_SEARCH_PARAMS
    ),
  };
}

// Customer search date ranges require a lower bound (`*` is only allowed as the upper).
const EPOCH = '1970-01-01T00:00:00Z';

export function routeCustomers(filters: CustomerFilters): V3Route {
  const query = translateSearchQuery(filters.query, customerBareTerm);
  const needsSearch = Boolean(query || filters.createdBefore || filters.modifiedBefore);

  if (!needsSearch) {
    return {
      path: '/customers',
      params: buildWireParams(
        {
          firstName: filters.firstName,
          lastName: filters.lastName,
          email: filters.email,
          createdSince: iso(filters.createdSince),
          modifiedSince: iso(filters.modifiedSince),
        },
        CUSTOMER_LIST_PARAMS
      ),
    };
  }

  return {
    path: '/customers/search',
    params: buildWireParams(
      {
        query: joinClauses([
          query,
          filters.firstName ? `firstName:${quoteValue(filters.firstName)}` : undefined,
          filters.lastName ? `lastName:${quoteValue(filters.lastName)}` : undefined,
          filters.email ? `email:${quoteValue(filters.email)}` : undefined,
          rangeClause('createdAt', filters.createdSince, filters.createdBefore, EPOCH),
          rangeClause('modifiedAt', filters.modifiedSince, filters.modifiedBefore, EPOCH),
        ]),
      },
      CUSTOMER_SEARCH_PARAMS
    ),
  };
}
