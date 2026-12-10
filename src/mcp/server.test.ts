import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { client as helpScoutClient } from '../lib/api-client.js';
import type { Conversation } from '../types/index.js';

let mcpServer: typeof import('./server.js');
let testClient: Client;

beforeAll(async () => {
  Object.assign(globalThis, {
    __VERSION__: 'test',
    __HOMEPAGE__: '',
  });
  mcpServer = await import('./server.js');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  testClient = new Client({ name: 'helpscout-test', version: '1.0.0' });
  // connectMcpServer, not getMcpServerForTesting().connect: the server is a
  // singleton (a second connect throws), and only the production path applies
  // retargetSchemaDialect — the dialect tests below read this same connection.
  await Promise.all([
    testClient.connect(clientTransport),
    mcpServer.connectMcpServer(serverTransport),
  ]);
});

afterAll(async () => {
  await testClient.close();
  delete (globalThis as { __VERSION__?: string }).__VERSION__;
  delete (globalThis as { __HOMEPAGE__?: string }).__HOMEPAGE__;
});

describe('Help Scout MCP server helpers', () => {
  it('registers the conversation tools needed for GTD triage', () => {
    const toolNames = mcpServer.getRegisteredToolsForTesting().map((tool) => tool.name);

    expect(toolNames).toEqual(
      expect.arrayContaining([
        'get_conversation',
        'get_conversation_threads',
        'list_draft_replies',
        'create_draft_reply',
        'update_draft_reply',
        'upsert_draft_reply',
        'download_attachment',
        'update_conversation_status',
        'assign_conversation',
        'create_note',
      ])
    );
  });

  // Locks the subject-less conversation defect (same family as the embedded
  // custom-field tests further down): Help Scout omits empty string fields
  // rather than sending "", so a conversation created from a subject-less
  // email has NO `subject` key. With `subject` required, one such conversation
  // failed output validation for the whole result set on search_conversations,
  // list_conversations, and search_by_customer. This payload mirrors the real
  // shape of HS conversation 3413928237 (#188422), one of four live specimens.
  it('validates conversations without a `subject` (real omit-when-empty shape)', () => {
    const conversationWithoutSubject = {
      id: 3413928237,
      number: 188422,
      type: 'email',
      folderId: 3486258,
      status: 'closed',
      state: 'published',
      // no `subject` key at all — Help Scout omits it, not sends ""
      preview: 'Hi there, Unfortunately we received this log from Airfoil Satellite...',
      mailboxId: 164710,
      createdAt: '2026-08-10T13:02:11Z',
      closedAt: '2026-08-10T14:49:00Z',
      source: { type: 'email', via: 'customer' },
      primaryCustomer: { id: 260017343, type: 'customer' },
      customFields: [{ id: 23657, name: 'App', value: '116016', text: 'Airfoil Satellite' }],
    };

    expect(
      mcpServer.outputSchemasForTesting.searchConversations.safeParse({
        conversations: [conversationWithoutSubject],
      }).success
    ).toBe(true);
    expect(
      mcpServer.outputSchemasForTesting.listConversations.safeParse({
        conversations: [conversationWithoutSubject],
        nextCursor: 'abc',
      }).success
    ).toBe(true);
    expect(
      mcpServer.outputSchemasForTesting.searchByCustomer.safeParse({
        conversations: [conversationWithoutSubject],
        meta: {
          email: 'customer@example.com',
          domain: 'example.com',
          organizationSearchSkipped: true,
          emailResults: 1,
          organizationResults: 0,
          totalAfterDedup: 1,
        },
      }).success
    ).toBe(true);

    // `preview` is the same omit-when-empty class (first thread with no body),
    // relaxed alongside subject even though the 60-day audit never caught it absent.
    const { preview: _preview, ...conversationWithoutPreview } = conversationWithoutSubject;
    expect(
      mcpServer.outputSchemasForTesting.searchConversations.safeParse({
        conversations: [conversationWithoutPreview],
      }).success
    ).toBe(true);
  });

  it('registers a discoverable assignment tool with nullable user or team IDs', async () => {
    const tools = await testClient.listTools();
    const assignment = tools.tools.find((tool) => tool.name === 'assign_conversation');

    expect(assignment?.description?.toLowerCase()).toContain('assign');
    expect(assignment?.description?.toLowerCase()).toContain('reassign');
    expect(assignment?.description?.toLowerCase()).toContain('assignee');
    expect(assignment?.inputSchema).toMatchObject({
      required: ['conversationId', 'assigneeId'],
      properties: {
        conversationId: expect.any(Object),
        assigneeId: expect.any(Object),
      },
    });
  });

  it.each([
    'assign',
    'reassign',
    'assignee',
  ])('finds conversation assignment through the %s tool search term', async (query) => {
    const result = await testClient.callTool({
      name: 'search_tools',
      arguments: { query },
    });
    if (!Array.isArray(result.content) || result.content[0]?.type !== 'text') {
      throw new Error('search_tools did not return text content');
    }
    const payload = JSON.parse(String(result.content[0].text));

    expect(payload.tools).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'assign_conversation' })])
    );
  });

  it('assigns through the MCP tool and returns structured success output', async () => {
    const resolveConversationId = vi
      .spyOn(helpScoutClient, 'resolveConversationId')
      .mockResolvedValue(123);
    const updateConversationAssignee = vi
      .spyOn(helpScoutClient, 'updateConversationAssignee')
      .mockResolvedValue();

    try {
      const result = await testClient.callTool({
        name: 'assign_conversation',
        arguments: { conversationId: '#48172', assigneeId: 456 },
      });

      expect(resolveConversationId).toHaveBeenCalledWith('#48172');
      expect(updateConversationAssignee).toHaveBeenCalledWith(123, 456);
      expect(result.structuredContent).toEqual({
        success: true,
        conversationId: 123,
        assigneeId: 456,
      });
    } finally {
      updateConversationAssignee.mockRestore();
      resolveConversationId.mockRestore();
    }
  });

  it('rejects an invalid MCP assignee before making an API request', async () => {
    const resolveConversationId = vi.spyOn(helpScoutClient, 'resolveConversationId');
    const updateConversationAssignee = vi.spyOn(helpScoutClient, 'updateConversationAssignee');

    try {
      const result = await testClient.callTool({
        name: 'assign_conversation',
        arguments: { conversationId: 123, assigneeId: -1 },
      });

      expect(result.isError).toBe(true);
      expect(resolveConversationId).not.toHaveBeenCalled();
      expect(updateConversationAssignee).not.toHaveBeenCalled();
    } finally {
      updateConversationAssignee.mockRestore();
      resolveConversationId.mockRestore();
    }
  });

  // Help Scout system-action threads (assigned/moved/merged) carry
  // action.associatedEntities. The action sub-object must stay passthrough so
  // its closed JSON output schema doesn't reject real payloads downstream.
  it('preserves unknown action fields on threads instead of rejecting them', () => {
    const thread = {
      id: 1,
      type: 'lineitem',
      createdAt: '2026-01-01T00:00:00Z',
      action: {
        type: 'movedFromMailbox',
        text: 'Moved from Sales',
        associatedEntities: { mailboxIds: [42] },
      },
    };

    const parsed = mcpServer.getThreadSchemaForTesting().parse(thread);

    expect(parsed.action?.associatedEntities).toEqual({ mailboxIds: [42] });
  });

  // Locks the search_tools discovery defect (was: 22 remembered vs 62 served).
  // Every tool registered on the MCP server must have a matching rememberTool()
  // entry, or it becomes invisible to the search_tools registry.
  it('remembers every tool registered on the MCP server', () => {
    const remembered = new Set(
      mcpServer.getRegisteredToolsForTesting().map((tool) => tool.name)
    );
    const served = mcpServer.getServerToolNamesForTesting();

    expect(served.length).toBeGreaterThan(0);

    const servedNotRemembered = served.filter((name) => !remembered.has(name));
    expect(servedNotRemembered).toEqual([]);

    const servedSet = new Set(served);
    const rememberedNotServed = [...remembered].filter((name) => !servedSet.has(name));
    expect(rememberedNotServed).toEqual([]);
  });

  // Locks the "narrower declared surface" defect. listAllConversations accepts
  // mailbox/tag/assignedTo (and, before v3, listCustomers accepted mailbox), but these tools
  // did not declare them — so a caller could not scope the request, and got an
  // UNSCOPED result reported as success. search_conversations was the sharp
  // case: it is the documented way to page through everything, yet without
  // `mailbox` it could only ever surface the highest-volume mailbox. Verified
  // live: mailbox "164714" returned 60/60 from that mailbox, while the same
  // search without it returned 60/60 from a different one.
  //
  // These are floors, not exact shapes — adding params is fine, dropping one
  // silently reintroduces the defect.
  it.each([
    ['search_conversations', ['status', 'assignedTo', 'mailbox', 'tag']],
    ['get_conversations_summary', ['status', 'mailbox', 'tag', 'assignedTo']],
    ['search_by_customer', ['email', 'status', 'mailbox', 'tag']],
    ['list_customers', ['query', 'firstName', 'lastName', 'email', 'cursor']],
  ])('%s declares the scope filters its client method supports', (tool, expected) => {
    expect(mcpServer.getToolInputKeysForTesting(tool)).toEqual(
      expect.arrayContaining(expected)
    );
  });

  // Help Scout's conversation list/search embed returns custom fields as
  // { id, name, value, text } with no `type`, so the shared conversation output
  // schema must not require it (#56).
  // v3 search cannot match an email domain (no wildcards; email: takes a whole
  // address), so search_by_customer reaches teammates through the customer's
  // organization: List Customers v3 by email, then a companyId: search.
  describe('search_by_customer organization leg', () => {
    const conv = (id: number): Conversation => ({
      id,
      number: id,
      threads: 1,
      type: 'email',
      folderId: 1,
      status: 'closed',
      state: 'published',
      subject: `Conversation ${id}`,
      preview: 'Hi there',
      mailboxId: 1,
      createdAt: '2026-12-01T00:00:00Z',
    });

    it('searches the organization by companyId and dedups against the email hits', async () => {
      const listCustomers = vi
        .spyOn(helpScoutClient, 'listCustomers')
        .mockResolvedValue({
          customers: [{ id: 9, createdAt: '', organizationId: 42 }],
          nextCursor: undefined,
        });
      const listAll = vi
        .spyOn(helpScoutClient, 'listAllConversations')
        .mockImplementation(async (filters) =>
          filters?.query?.startsWith('companyId:') ? [conv(1), conv(2)] : [conv(1)]
        );

      try {
        const result = await testClient.callTool({
          name: 'search_by_customer',
          arguments: { email: 'ada@acme.example', status: 'closed' },
        });
        expect(listCustomers).toHaveBeenCalledWith({ email: 'ada@acme.example' });
        expect(listAll).toHaveBeenCalledWith(
          expect.objectContaining({ query: 'companyId:42', status: 'closed' }),
          25
        );
        const content = result.structuredContent as {
          conversations: Array<{ id: number }>;
          meta: Record<string, unknown>;
        };
        expect(content.conversations.map((c) => c.id)).toEqual([1, 2]);
        expect(content.meta).toMatchObject({
          organizationId: 42,
          organizationSearchSkipped: false,
          emailResults: 1,
          organizationResults: 2,
          totalAfterDedup: 2,
        });
      } finally {
        listCustomers.mockRestore();
        listAll.mockRestore();
      }
    });

    it('skips the organization lookup for generic mail domains', async () => {
      const listCustomers = vi.spyOn(helpScoutClient, 'listCustomers');
      const listAll = vi
        .spyOn(helpScoutClient, 'listAllConversations')
        .mockResolvedValue([conv(1)]);

      try {
        const result = await testClient.callTool({
          name: 'search_by_customer',
          arguments: { email: 'ada@gmail.com' },
        });
        expect(listCustomers).not.toHaveBeenCalled();
        expect(listAll).toHaveBeenCalledTimes(1);
        expect((result.structuredContent as { meta: Record<string, unknown> }).meta).toMatchObject(
          { organizationSearchSkipped: true, organizationResults: 0 }
        );
      } finally {
        listCustomers.mockRestore();
        listAll.mockRestore();
      }
    });
  });

  describe('conversations whose custom fields come from the embed', () => {
    const conversation: Conversation = {
      id: 123,
      number: 48172,
      threads: 1,
      type: 'email',
      folderId: 1,
      status: 'active',
      state: 'published',
      subject: 'Audio Hijack license',
      preview: 'Hi there',
      mailboxId: 1,
      createdAt: '2026-06-23T00:00:00Z',
      customFields: [
        { id: 23657, name: 'App', value: '116013', text: 'Audio Hijack' },
        { id: 23658, name: 'Plan', value: 'Pro', type: 'text' },
      ],
    };

    function expectEmbeddedCustomFields(result: Awaited<ReturnType<Client['callTool']>>) {
      expect(result.isError).toBeFalsy();
      const content = result.structuredContent as {
        conversations?: Array<{ customFields?: unknown }>;
        conversation?: { customFields?: unknown };
      };
      const returned = content.conversation ?? content.conversations?.[0];
      expect(returned?.customFields).toEqual(conversation.customFields);
    }

    it.each([
      ['search_conversations', {}],
      ['search_by_customer', { email: 'someone@example.com' }],
    ])('returns them from %s', async (name, args) => {
      const listAllConversations = vi
        .spyOn(helpScoutClient, 'listAllConversations')
        .mockResolvedValue([conversation]);
      const listCustomers = vi
        .spyOn(helpScoutClient, 'listCustomers')
        .mockResolvedValue({ customers: [], nextCursor: undefined });

      try {
        expectEmbeddedCustomFields(await testClient.callTool({ name, arguments: args }));
      } finally {
        listAllConversations.mockRestore();
        listCustomers.mockRestore();
      }
    });

    it('returns them from list_conversations', async () => {
      const listConversations = vi.spyOn(helpScoutClient, 'listConversations').mockResolvedValue({
        conversations: [conversation],
        nextCursor: undefined,
      });

      try {
        expectEmbeddedCustomFields(
          await testClient.callTool({ name: 'list_conversations', arguments: {} })
        );
      } finally {
        listConversations.mockRestore();
      }
    });

    it('returns them from get_conversation', async () => {
      const resolveConversationId = vi
        .spyOn(helpScoutClient, 'resolveConversationId')
        .mockResolvedValue(123);
      const getConversation = vi
        .spyOn(helpScoutClient, 'getConversation')
        .mockResolvedValue(conversation);

      try {
        expectEmbeddedCustomFields(
          await testClient.callTool({
            name: 'get_conversation',
            arguments: { conversationId: 123 },
          })
        );
      } finally {
        getConversation.mockRestore();
        resolveConversationId.mockRestore();
      }
    });
  });

  it('accepts only verified unsent message drafts in lifecycle outputs', () => {
    const { draftReplyWriteOutputSchema } = mcpServer.getDraftReplySchemasForTesting();
    const result = {
      success: true as const,
      conversationId: 123,
      threadId: 456,
      action: 'updated' as const,
      verified: true as const,
      draft: {
        conversationId: 123,
        threadId: 456,
        type: 'message' as const,
        state: 'draft' as const,
        status: 'active' as const,
        body: 'Desired text',
        preview: 'Desired text',
        createdAt: '2026-08-12T00:00:00Z',
      },
    };

    expect(draftReplyWriteOutputSchema.parse(result)).toEqual(result);
    expect(() =>
      draftReplyWriteOutputSchema.parse({
        ...result,
        draft: { ...result.draft, state: 'published' },
      })
    ).toThrow();
    // A draft written on a pending or closed conversation carries THAT status — Help Scout
    // stamps the conversation's status onto the thread. Upstream asserted this threw; that
    // would 32602 the whole call for a legitimate draft, the same defect class as the
    // subject-less `subject` literal. It must parse.
    expect(
      draftReplyWriteOutputSchema.parse({
        ...result,
        draft: { ...result.draft, status: 'pending' },
      })
    ).toBeTruthy();
    // `status` is also absent on some thread types, so it must be optional, not just loose.
    const { status: _status, ...draftWithoutStatus } = result.draft;
    expect(
      draftReplyWriteOutputSchema.parse({ ...result, draft: draftWithoutStatus })
    ).toBeTruthy();
  });
});

// Locks the JSON Schema dialect regression that zod 4 introduced with the
// upstream v2.17.1 merge. The SDK converts our schemas without passing a
// target, so zod 4 labelled every one draft-07; MCP hosts validate outputSchema
// with a 2020-12-only validator and fail every call to such a tool client-side,
// which made all 21 tools declaring one unusable ("Tool 'search_conversations'
// has an invalid outputSchema: JSON Schema declares an unsupported dialect").
// A rebuild does not fix this — it is an emission defect, not stale output.
describe('emitted JSON Schema dialect', () => {
  const DIALECT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

  // Drives the real SDK emission path over the shared in-memory transport
  // (connected through connectMcpServer in beforeAll), so this asserts what an
  // MCP host actually receives rather than a reimplementation.
  async function listToolsOverTransport() {
    const { tools } = await testClient.listTools();
    return tools;
  }

  it('labels every emitted schema 2020-12, the only dialect hosts must support', async () => {
    const tools = await listToolsOverTransport();

    const withOutput = tools.filter((tool) => tool.outputSchema);
    // Guards against passing vacuously if the schemas are ever dropped instead
    // of fixed — the failure this regression would otherwise be "resolved" by.
    expect(withOutput.length).toBeGreaterThanOrEqual(21);

    const dialects = new Set<unknown>();
    for (const tool of tools) {
      for (const schema of [tool.inputSchema, tool.outputSchema]) {
        if (schema && '$schema' in schema) dialects.add(schema.$schema);
      }
    }

    expect([...dialects]).toEqual([DIALECT_2020_12]);
  });

  // The fix relabels the dialect rather than re-converting, which is only sound
  // while zod emits identical bodies for both targets. If a schema ever uses a
  // construct that genuinely differs (tuple `items` -> `prefixItems`, boolean
  // `exclusiveMinimum`, `definitions` -> `$defs`), this fails and the fix must
  // become a real re-conversion instead of a label change.
  it('emits identical bodies under both targets, so relabelling stays lossless', async () => {
    const z4mini = await import('zod/v4-mini');
    const schemas = mcpServer.getRegisteredOutputSchemasForTesting();

    expect(Object.keys(schemas).length).toBeGreaterThanOrEqual(21);

    for (const [name, schema] of Object.entries(schemas)) {
      const convert = (target: 'draft-7' | 'draft-2020-12') => {
        // biome-ignore lint/suspicious/noExplicitAny: SDK-internal zod schema
        const { $schema, ...body } = z4mini.toJSONSchema(schema as any, {
          target,
          io: 'output',
        }) as Record<string, unknown>;
        void $schema;
        return body;
      };

      expect(convert('draft-2020-12'), `${name} differs between targets`).toEqual(
        convert('draft-7')
      );
    }
  });
});
