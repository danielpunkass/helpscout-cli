---
name: helpscout
description: Read and manage Help Scout support data — conversations, threads, replies, notes, tags, customers, mailboxes, saved replies, workflows, users, teams, and analytics reports — via a bundled Help Scout CLI binary. Use when the user mentions Help Scout, a support inbox, support tickets or conversations, customer email history, canned/saved replies, support volume or happiness metrics, or asks to look up, triage, reply to, tag, assign, snooze, or close a support conversation.
---

# Help Scout

Bundled CLI for Help Scout's Mailbox API 2.0 (helpscout-cli v{{VERSION}}). Outputs JSON on
stdout, so pipe to `jq` freely.

## Running the CLI

Invoke the binary bundled with this skill:

```bash
"$SKILL_DIR/bin/{{BINARY_NAME}}" conversations list
```

`$SKILL_DIR` is this skill's base directory, given when the skill loaded. Set it once per
session rather than repeating the full path. If the binary cannot execute (wrong platform, or
macOS quarantine — clear with `xattr -d com.apple.quarantine`), fall back to a `helpscout` on
PATH; the commands are identical.

## Authentication

Check first — every data command fails without credentials:

```bash
helpscout auth status     # {"authenticated": true, ...} when ready
```

`authenticated: true` is what matters. `configured` only reports whether the app ID and secret
could be read from the keychain, and it can be `false` while every command works. Don't stop on
it. If `authenticated` is false, the user must create an OAuth app at Help Scout > Your Profile > My Apps,
then run `helpscout auth login --app-id ID --app-secret SECRET`. Do not invent credentials.
`HELPSCOUT_APP_ID` / `HELPSCOUT_APP_SECRET` / `HELPSCOUT_MAILBOX_ID` are honored as an
alternative.

## Controlling output size

Conversation payloads are large and thread bodies are HTML. Default to the narrowest output
that answers the question:

| Flag | Effect |
| --- | --- |
| `-f, --fields id,number,subject,status` | Whitelist fields, applied to each record in a list |
| `-p, --plain` | Strip HTML from body fields |
| `-c, --compact` | Single-line JSON |
| `--summary` (on `conversations list`) | Aggregate counts instead of the conversation list |

Global flags go before the subcommand: `helpscout -p conversations threads 456`.

## Conversation numbers are not conversation ids

The number a user quotes ("issue 27146"), and the number shown in the Help Scout UI, is **not**
the id that commands take. Many conversation commands (`view`, `threads`, `note`, `status`,
`assign`, `add-tag`, `remove-tag`, `delete`, `draft-reply`) accept the ticket number prefixed
with `#` and resolve it for you:

```bash
helpscout -p conversations threads '#27146'
helpscout conversations view '#27146' -f id,number,subject,status
# → {"id":3379889773,"number":27146,...}
```

Quote it, because `#` starts a shell comment. `update`, `snooze`/`unsnooze`, `fields`/`set-field`,
`update-thread` and the attachment commands take only the real id, so read it from `view` first. Passing a bare number where an id belongs returns a 404. If a
conversation with that ticket number exists, the error carries a `hint` that names the real id.

To look a number up through a list, use `--status all`. `conversations list` defaults to
active conversations, so a lookup without it silently misses anything closed. A list with no
matches prints just `{}` (with `--all`, `{"count":0}`). Either means "not found", not "command
failed".

## Common workflows

```bash
# Triage: what is open right now
helpscout conversations list --status active -f id,number,subject,status

# Volume snapshot rather than the full list
helpscout conversations list --status active --summary

# Search (see "Searching" below for the syntax)
helpscout conversations list --status all -q 'email:john@example.com'
helpscout conversations list --status all -q 'body:"license key" AND tag:billing'

# Read a thread history as plain text, including internal notes
helpscout -p conversations threads 456 --include-notes

# Find a customer, then open their record
helpscout customers list --email john@example.com
helpscout customers list -q 'firstName:John AND lastName:Smith'
helpscout customers view 789
```

`conversations threads` shows email communications only by default. Add `--include-notes` for
internal notes, or `--all` for line items, workflow entries, and other machinery.

Resolve a mailbox once with `helpscout mailboxes list` and reuse its id; set a default with
`helpscout mailboxes set-default <id>` when the user works in a single inbox.

## Searching

`-q` uses Help Scout's v3 search syntax, which is strict. A malformed query fails with
`400 "The search query is invalid"` rather than quietly returning everything.

- Write each term as `field:value`, with no space after the colon. Quote values that contain
  spaces: `subject:"license key"`.
- Conversation fields: `subject`, `body`, `email` (the customer's whole address),
  `contactId`, `companyId`, `tag`, `status`, `number`, `inboxId`, `assignedId`, `type`,
  `createdAt`, `modifiedAt`.
- Customer fields (`customers list -q`): `firstName`, `lastName`, `email`, `phone` (digits),
  `background`, `createdAt`, `modifiedAt`.
- Operators are uppercase `AND` / `OR` / `NOT` (customers: no `NOT`). They have no
  precedence, so use parentheses when you mix them: `(tag:a OR tag:b) AND status:closed`.
- Dates are ranges of full UTC timestamps: `createdAt:[2026-01-01T00:00:00Z TO *]`. Prefer
  the `--created-since` / `--created-before` / `--modified-since` / `--modified-before` flags,
  which build the range for you.
- A bare word or `"quoted phrase"` is searched in subject and body (for customers: name,
  email, or phone). Adjacent terms are AND-joined.
- No wildcards, no partial words, and no domain match: `email:` needs a whole address. To
  find a company's tickets, take `organizationId` from the customer record and search
  `companyId:<id>`.
- v2-era fields such as `customer:` and `mailboxid:` are rejected.
- `--status`, `--mailbox`, `--tag` and `--assigned-to` combine with `-q`. A search without
  `--status` and without its own `status:` clause covers active conversations only.

Results are paged with a cursor. A response that has more results carries `nextCursor`; pass
it back with `--cursor <value>` for the next page, or use `--all` to fetch every page (on
`customers list`, combine with `--max N`). There are no page numbers. `customers list` covers
every inbox, is always newest first, and takes no `--mailbox` or sort flags.

Further rules:

- **Statuses.** `--status all` includes spam. Use `--status open` (active plus pending) or name
  the statuses when spam should be left out.
- **No stemming.** `refund` does not match `refunds` or `refunded`. List each form:
  `-q '(refund OR refunds OR refunded)'`.
- **Dates.** Both bounds of the date flags are inclusive. A plain date such as `2026-12-01`
  means midnight in the machine's local time zone. Pass a full timestamp with `Z` when UTC
  matters.
- **Body text.** `body:` matches any thread in the conversation, staff replies included, so a
  hit does not prove the customer wrote the phrase. Read the threads to confirm.

### Lookup recipes

```bash
# A customer's conversations: find the customer, then search by contactId
helpscout customers list -q 'lastName:Smith'                      # → id 563886637
helpscout conversations list --status all -q 'contactId:563886637'

# Everything from a company when all you have is its domain. Customer search cannot
# match a domain, but a bare-word conversation search can find its text in a message.
helpscout conversations list --status all -q 'example.com' -f id,number,primaryCustomer
helpscout customers view <primaryCustomer.id>                     # → organizationId
helpscout conversations list --status all -q 'companyId:<organizationId>'

# "Assigned to me": filters take a numeric user id, not "me"
helpscout users me -f id                                          # → 617709
helpscout conversations list --status active --assigned-to 617709
```

A conversation with no assignee has no `assignee` key at all, so `-f ...,assignee` prints
nothing for it. A customer's `conversationCount` can read 0 even when they have a conversation
(seen when that conversation was spam), so search by `contactId` rather than trusting the count.

## Investigating customer-supplied files

Bug reports arrive as attachments — logs, crash reports, zip archives. `-o` takes a **file
path**, not a directory; pointing it at a directory fails, and the failure is easy to miss
because errors print as JSON rather than exiting loudly.

```bash
helpscout conversations attachments 3379889773
# → filename, mimeType, size, threadId per attachment

helpscout conversations attachment-download 3379889773 949578308 -o "$SCRATCH/Archivio.zip"
unzip -q "$SCRATCH/Archivio.zip" -d "$SCRATCH/archivio"
```

Download into a scratch directory rather than the user's project. Check `size` before
downloading — support archives are routinely tens or hundreds of MB unpacked, so summarize
large logs with a script instead of reading them whole.

## Before writing

`reply` sends real email to a real customer, and `delete` is permanent. Confirm the exact
recipient and body with the user before running `conversations reply`, `conversations delete`,
`conversations update`, or any `customers` mutation. Drafting the command and showing it for
approval is the correct default.

Notes (`conversations note`) are internal-only and safe to add without the same ceremony.

Write endpoints are rate limited to 12 requests per 5 seconds (200 reads/minute overall). Batch
work sequentially rather than in parallel; a 429 means back off.

## Errors

Failures print JSON rather than throwing:

```json
{ "error": { "name": "Not Found", "detail": "...", "statusCode": 404 } }
```

A 401 after a successful `auth status` usually means an expired token — `helpscout auth refresh`.

## Full command reference

Generated from the binary's own `--help`, so flags are exact. Read the one file matching the
task instead of guessing flags:

{{REFERENCE_INDEX}}
- global flags — `references/global-options.md`
