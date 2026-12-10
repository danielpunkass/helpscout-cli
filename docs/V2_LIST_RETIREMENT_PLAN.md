# Retirement of the v2 List Endpoints: Migration Plan

**Drafted:** 2026-12-09 · **Status:** IMPLEMENTED on branch `v3-list-migration` (from `upstream/main`) and merged into the fork's `main`, 2026-12-09. Not pushed. See **Implementation record** at the end.
**Deadline:** **2027-03-01**. After that date `GET /v2/conversations` and `GET /v2/customers`
return errors.
**Trigger:** Help Scout email "[Action Needed] Update your Help Scout API integration by
March 1" (2026-12-09), plus the changelog entry of the same date.
**Sources:** developer.helpscout.com pages *List Conversations (v3)*, *Search Conversations
(v3)*, *List Customers (v3)*, *Search Customers (v3)*, and the Mailbox API changelog (all
read 2026-12-09). Anything marked **[verify]** came from a partial read or from sources
that conflict. Phase 0 checks those items against live responses.

## What Help Scout is changing

| Retiring | Replacement for typed filters | Replacement for `query=` |
|----------|-------------------------------|--------------------------|
| `GET /v2/conversations` | `GET /v3/conversations` (List v3) | `GET /v3/conversations/search` (Search v3) |
| `GET /v2/customers` | `GET /v3/customers` (List v3) | `GET /v3/customers/search` (Search v3) |

All other endpoints keep working: get, create and update for conversations, customers and
threads. Until the sunset date, the v2 responses carry `Deprecation: true`,
`Sunset: Mon, 01 Mar 2027 00:00:00 GMT` and a `Link` header to the successor endpoint.

Rules that shape the design:

- **Cursor pagination everywhere.** `page=N` and `page.totalPages` are gone. Follow
  `_links.next.href` until it is absent. On List Conversations v3, a cursor is valid only for
  the sort it was issued with; sending it with a different sort returns 400.
- **v3 is strict.** Unknown parameters, blank values and values of the wrong type return 400.
  v2 silently ignored them, which is the reason `query-params.ts` exists.
- **List and Search are separate endpoints.** On Search v3, `query` is the *only* filter, and
  typed filters sent alongside it are rejected. Any status, inbox, tag or assignee scope must
  be written as a clause inside the query.
- **Search has no default status.** Without a status clause it returns closed and spam
  conversations too. v2 defaulted to active.
- **Search syntax is stricter than v2:**
  - Bare words are not supported. Every term must be `field:value`.
  - No wildcards, no `+`/`-` modifiers, no date math (`NOW-1HOUR`).
  - Operators must be uppercase.
  - Operators have no precedence, so mixed expressions need parentheses.
  - Dates must be full UTC timestamps.
  - Customer search does not support `NOT`.
- **Field renames.** `mailbox` becomes `inboxId` (List) or `inbox:`/`inboxId:` (Search).
  `assigned_to` becomes `assignedId`. Search fields: `customerIds` becomes `contactId` and
  `replyUserIds` becomes `replyFromId`.
- **Conversation sort fields** are limited to `createdAt` (the default, descending),
  `modifiedAt`, `number` and `waitingSince`. The v2 values `status`, `subject`,
  `customerEmail`, `customerName`, `mailboxid` and `score` are gone.
- **Folders.** Conversations can no longer be listed by folder. We never did this, so
  nothing breaks.
- **Customer list.**
  - No `mailbox`, `sortField`, `sortOrder` or `query` parameters.
  - Results are always sorted by `createdAt`, newest first.
  - Filters: `firstName`/`lastName` match the whole name, `email` matches a whole address;
    `createdSince` and `modifiedSince` are also available.
  - Search Customers covers names, email, phone, background and date ranges.
  - Both customer endpoints require the "Access the contacts and companies directory"
    permission. Without it they return 403.
- **Cost.** Each search request counts as **2** against the rate limit. Search Conversations
  pages have a fixed size of 25, Search Customers pages a fixed size of 50.

## Where we call the retiring endpoints

Every call goes through three client methods in `src/lib/api-client.ts`:
`listConversations`, `listAllConversations` (which wraps it) and `listCustomers`.

| # | Caller | Path | What it sends today |
|---|--------|------|---------------------|
| 1 | `findConversationByNumber` (used by `#N` in `resolveConversationId` and by the 404 ticket-number hint) | `api-client.ts:612` | `query=number:N&status=all` |
| 2 | CLI `conversations list` (single page) | `commands/conversations.ts:220` | mailbox, status, tag, assignedTo, sortField/Order, `page`, embed, query plus folded date ranges |
| 3 | CLI `conversations list --all` / `--summary` | `commands/conversations.ts:194,208` | same filters, walked by page number |
| 4 | MCP `list_conversations` | `mcp/server.ts:1013` | status (default `all`), mailbox, tag, assignedTo, normalized query, dates, `page` |
| 5 | MCP `search_conversations` | `mcp/server.ts:1225` | query, status, assignedTo, mailbox, tag, dates, `maxResults` |
| 6 | MCP `get_conversations_summary` | `mcp/server.ts:1283` | status, mailbox, tag, assignedTo, dates |
| 7 | MCP `search_conversations_by_customer` | `mcp/server.ts:2875,2883` | `email:<addr>` leg **and a bare `@domain` leg** |
| 8 | CLI `customers list` (default v2 path) | `commands/customers.ts:87` | mailbox, firstName, lastName, sortField/Order, page, query plus dates |
| 9 | MCP `list_customers` | `mcp/server.ts:1424` | query, firstName, lastName, mailbox, page |
| 10 | CLI `customers list --v3` / MCP `list_customers_v3` | `api-client.ts:1395` | already v3, but forwards `query`, which the List Customers v3 migration table says is **unsupported** **[verify]: a changelog entry says existing users keep it** |

Already migrated: `getConversationV3`, the v3 threads endpoint, `listCustomersV3` with its
`listAllCustomersV3` cursor walker, and the version-aware `request()`. See
`HSAPI_V3_ADOPTION_PLAN.md`.

## Problems that need a design decision

1. **Free-text queries.** `normalizeSearchQuery` turns `refund paddle` into
   `refund AND paddle`. Search v3 rejects bare words, so every free-text query sent by the
   MCP tools (and `-q` from the CLI) would return 400. **Proposal:** rewrite each bare token
   as `(subject:"t" OR body:"t")` and pass `field:value` tokens through unchanged. Document
   the change in the tool descriptions.
2. **The domain leg of `search_conversations_by_customer`.** It sends a bare `@domain` query.
   v3 has no domain match: `email:` matches the customer's whole address only, and wildcards
   are not supported. **Options:**
   - (a) Drop the domain leg and say so in the tool description.
   - (b) Replace it with `companyId:` when the customer has an organization.
   - (c) Use Search Customers to find addresses at the domain, which also needs a wildcard
     and so fails the same way.

   **Recommendation: (a), plus (b) if the organization is cheap to get.** Phase 0 should
   test whether `email:` accepts anything domain-like.
3. **List or Search.** A single router chooses per call:
   - **List v3** when the only filters are typed ones: inboxId, status, tag, assignedId,
     number, `createdSince`, `modifiedSince`, sort and embed. List costs one rate-limit unit
     and supports `embed=threads` (`--summary` relies on it).
   - **Search v3** when there is a free-text or `field:` query, or an upper date bound
     (`createdBefore`/`modifiedBefore`, since List only has "since" filters). The router
     folds the typed filters into clauses (`status:(active OR pending)`, `inboxId:`, `tag:`,
     `assignedId:`) and **always adds a status clause unless status is `all`**, because
     Search has no default status.

   `buildDateQuery` stops forcing every date into the query. A "since" date becomes a typed
   parameter on List and a range clause only on Search.
4. **Status values.** v3 List accepts `active, all, closed, open, pending, spam`, where
   `open` means active plus pending. The v3 Search clause accepts
   `active, pending, closed, spam`. The router maps `open` to `(active OR pending)` and `all`
   to no clause.
5. **Pagination surface (breaking).** The CLI options `--page` (on `conversations list` and
   `customers list`) become `--cursor`. The MCP `page` input becomes `cursor`, and the output
   `page` object becomes `nextCursor`. **Hazard:** the outputSchema changes in
   `listConversationsOutputSchema` and `listCustomersOutputSchema` take effect when the tool
   is registered (see `UPSTREAM_SYNC.md`, hazard 3). Make `nextCursor` optional, not a
   literal. Remove `page` from the schema in the same commit.
6. **Customer list capability loss.**
   - `--mailbox`: remove it, or reject it with a clear error. v3 silently ignores `mailbox`,
     so passing it would be a hidden no-op.
   - `--sort-field`/`--sort-order`: remove. Results are always newest first.
   - `--query`: route to Search Customers.
   - `--first-name`/`--last-name`: matching becomes whole-name.
7. **Conversation object shape [verify].** The List v3 example still shows `mailboxId` and
   `folderId`, while the Search migration notes mention `inboxId`. `normalizeConversations`,
   `summarizeConversations`, `extractThreadInfo` and the MCP output schemas all read these
   fields, so compare against a live response before changing any types. Customer objects
   from v3 always include their embedded arrays, so check that `cleanCustomer` handles them.

## Phases

### Phase 0: live verification (small; do first)

Use a scratch script against the Red Sweater account and record the results in this file:

- Full JSON of one page each from List Conversations v3, Search Conversations v3 and Search
  Customers v3. Diff the conversation and customer fields against v2, especially
  `mailboxId`/`inboxId` and `folderId`.
- Page sizes for List Conversations v3 and List Customers v3, which the docs don't state.
- Whether List Customers v3 accepts `query` for our account.
- What `email:` accepts in Search Conversations, for problem 2.
- Hit `GET /v2/conversations` and confirm the `Deprecation`, `Sunset` and `Link` headers are
  present.

### Phase 1: client building blocks (no caller changes)

- Write one generic `walkCursor<T>(firstPage, maxResults)` helper. Refactor
  `listAllCustomersV3` to use it.
- Add `listConversationsV3(params)`, `searchConversationsV3(query, {cursor, sort, embed})`
  and `searchCustomersV3(query, cursor)`, each with a `QueryParamSpec`
  (`CONVERSATION_LIST_V3_PARAMS`: `mailbox→inboxId`, `assignedTo→assignedId`, and so on).
  Keep the gate even though v3 now returns 400 for unknown parameters: a local error is
  clearer than an HS 400.
- Return `nextCursor` the same way `listCustomersV3` does. Pass `next.href` through
  unchanged, because the Search links already carry the query and sort.
- **Deprecation check.** In `request()`, when a response has a `Deprecation` header, write
  a one-time warning to stderr naming the path and the `Sunset` date. This finds any call we
  missed, including future upstream merges. Cover it with a unit test.
- Add a hint to `errors.ts`: a 403 from a v3 customer endpoint means the directory
  permission is missing.

### Phase 2: query translation (the hard part; heaviest test coverage)

- Add `src/lib/conversation-query.ts`. It takes the filter set callers use today
  `{status, mailbox, tag, assignedTo, query, dates, sort, embed}` and returns either
  `{kind:'list', params}` or `{kind:'search', query}`. It implements problems 1, 3 and 4.
- Write table-driven tests for every row of the HS v2→v3 mapping tables, for status, bare
  terms, quoted phrases, explicit operators that already exist in the input, and the "no
  precedence" parenthesization.
- Rework `normalizeSearchQuery` and `buildDateQuery` here, or retire them.

### Phase 3: switch callers (one commit per row group in the table above)

1. `findConversationByNumber`: use List v3 `?number=N&status=all`. This is the simplest and
   cheapest switch, and it keeps `#N` resolution working.
2. CLI `conversations list` (single page, `--all`, `--summary`) and MCP `list_conversations`,
   `search_conversations`, `get_conversations_summary`.
3. `search_conversations_by_customer`, as decided in problem 2.
4. Customers: CLI `customers list` and MCP `list_customers` use List v3 or Search Customers
   v3. `--v3` becomes the default; keep the flag as an accepted no-op for one release. Merge
   `list_customers_v3` into `list_customers`, or keep it as an alias. `listCustomersV3` stops
   forwarding `query`.

### Phase 4: cleanup and docs

- Delete `listConversations`, `listAllConversations`, `listCustomers`,
  `CONVERSATION_LIST_PARAMS`, `CUSTOMER_LIST_PARAMS`, and their v2 tests.
- Update the CLI help text (sort fields, status list, `--cursor`), the MCP tool descriptions,
  and `skill/SKILL.md`. Its examples use `-q 'status:open customer:…'` and
  `-q 'number:27146'`, which need the new syntax, and they should prefer `#N` for lookups.
- Also update `README.md`, `API_COVERAGE.md`, and the `V3_ROADMAP.md` checklist.
- Run the gates: `bun run typecheck && bun run lint && bun run test`, then
  `bun run build`. Restart Claude Code to load the new MCP tools, then smoke-test `#N`
  lookup, a tag+status list, a free-text search, a customer email lookup and `--summary`.
- **Version.** The CLI and MCP changes break existing usage (cursor instead of page, removed
  options), so bump the version.

## Upstream

Check whether stephendolan has started on this, using `git log` and the issues. This is
forced work for every user of the CLI, so upstream will almost certainly do it. Under the
issues-not-PRs policy (`UPSTREAM_ISSUES_PLAN.md`), file one issue that links the changelog
entry and describes the bare-term and status-default problems. If upstream ships before we
do, adopt their version and keep only fork-specific work (the deprecation check, the
domain-leg decision).

## Timeline

There are about 11 weeks until the sunset date. Phase 0 and Phase 1 take a session. Phase 2
is the bulk of the work. Phase 3 and Phase 4 take one or two sessions. **Target completion:
mid-January 2027**, which leaves time for upstream reconciliation and for real use in the
daily-driver MCP setup before March 1.

## Open decisions

- Problem 2: how to handle the domain leg (recommendation: drop it, and use `companyId` if
  that's cheap).
- Problem 1: whether rewriting bare words as `(subject OR body)` is acceptable, or whether
  bare words should be rejected with a helpful error.
- Whether to keep `list_customers_v3` as a separate MCP tool or merge it into
  `list_customers`.
- Whether to ship before upstream or wait for upstream's implementation.

## Implementation record (2026-12-09)

### Phase 0 findings (live, Red Sweater account)

- **Objects are unchanged.** v3 conversation and customer objects have exactly the same
  keys as v2. `mailboxId` and `folderId` are still present (the `inboxId` rename applies only
  to filters). No type or schema changes were needed.
- **Page sizes.** List Conversations v3: 25. List Customers v3 and Search Customers v3: 50.
- **Strictness.** Unknown parameters return 400, including the v2 names `mailbox`, `page`
  and `query` on List Conversations v3, `query` on List Customers v3 (so the old
  `customers list --v3 -q` was already broken), and `status` sent alongside a Search query.
  Exception: `mailbox` on List Customers v3 is accepted and silently ignored.
- **Search syntax.** A bare word, lowercase `and`, `customer:`, `mailboxid:`, date-only
  values and `email:*@domain` all return 400. `email:@domain` and `email:domain` return no
  results. The following all work: `subject:`, `body:`, quoted phrases, `NOT`, `{}` and `[]`
  ranges, `status:(active OR pending)`, `contactId:` and `companyId:`.
- **The new endpoints send no `Deprecation` header.** The v2 list endpoints do: `Deprecation`,
  `Sunset` and a `Link` header with `rel="successor-version"`.
- **Assignee filter.** v3 `assignedId` returns the same results as v2 `assigned_to` for a
  user. Team IDs could not be checked because the account has no teams.

### Decisions made

- **Problem 1 (bare words).** Rewritten as `(subject:"t" OR body:"t")`. For customers: an
  email-looking term becomes `email:`, a phone-looking term becomes `phone:` (digits only),
  and anything else becomes `(firstName OR lastName)`. Adjacent terms get an explicit `AND`.
  The v2 field names `mailboxid`, `mailbox`, `customerIds` and `replyUserIds` are renamed to
  their v3 equivalents.
- **Problem 2 (domain leg).** Replaced with an organization leg. List Customers v3 is queried
  by email (1 request); if that customer has an `organizationId` and the domain is not a
  generic mail provider, the tool runs a `companyId:<id>` search. In `meta`, the `domain*`
  fields became `organizationId`, `organizationSearchSkipped` and `organizationResults`.
- **Search status default.** `active`, unless the caller passed a status or wrote a
  `status:` clause in their own query.
- **`list_customers_v3`** is kept as an alias of `list_customers`. The CLI `--v3` flag is a
  hidden no-op.
- **Removed:** CLI `--page` (replaced by `--cursor`), `customers list --mailbox`,
  `--sort-field` and `--sort-order`; MCP `page` input and `page` output (replaced by
  `cursor` / `nextCursor`), and the `mailbox` input on `list_customers`. The conversation
  `--sort-field` help now lists only the v3 values.

### Verification

- Ran `bun run typecheck`, `bun run lint` and `bun run test` (194 tests). All pass.
- Live CLI smoke tests passed for: `#N` lookup, paging with a cursor, free text, quoted
  phrases, `field:` queries, v2 `mailboxid:`, date ranges with `--all`, `--summary`,
  tag + OR queries, open + inbox + sort, a bad status (local error), an invalid v3 field
  (HS 400), and customers via email, query, name, a date range and `--v3`.
- Live MCP smoke tests passed for: `list_conversations`, `search_conversations`,
  `get_conversations_summary`, `search_by_customer` (organization leg found
  `companyId:45434221`), `list_customers`, `list_customers_v3` and `get_conversation '#N'`.
- The deprecation warning fired live on `GET /v2/customers`.

### Still open

- `bun run format:check` already fails on the base commit. Only the new files were
  formatted.
- Merged into the fork's `main` on 2026-12-09. The ticket-number 404 hint now uses List v3's
  `number=` filter, and `skill/SKILL.md` documents the v3 search syntax, cursor paging, and
  `#N` references.
- **The installed skill is still on its old bundled binary (v2.8.3, which uses the v2 list
  endpoints).** Rebuild it with `scripts/build-skill.ts` and reinstall it into
  `~/.claude/skills/helpscout` before 2027-03-01.
- Breaking surface: bump the version when releasing.
- Upstream issue (stephendolan): not filed.
