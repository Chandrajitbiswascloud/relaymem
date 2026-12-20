#!/usr/bin/env node
/**
 * RelayMem Stdio MCP Server (JSON-RPC 2.0)
 * Exposes the exact Geniffy coding-agent memory tool contract so Claude Code,
 * Cursor, Codex, and OpenCode can connect directly to the shared project space.
 */
import readline from 'node:readline';
import { MemoryStore, DEFAULT_SPACE } from './store.js';
import { GeniffyAdapter } from './engine.js';

const store = new MemoryStore();
const adapter = new GeniffyAdapter(store);
const configuredKey = process.env.RELAYMEM_TEAMMATE_KEY || '';
const requestedSpace = process.env.GENIFFY_SPACE || DEFAULT_SPACE;

const TOOLS = [
  {
    name: 'briefing',
    description:
      'Call at the start of every coding session with the task description. Returns known dead ends to skip, approved skills, pending-review skills, stale/corrected warnings, and the latest handoff (done, next, broken).',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Current bug, ticket, or task description.' },
        tool: { type: 'string', description: 'Calling agent tool (claude-code, cursor, codex, opencode).' },
        teammate: { type: 'string', description: 'Teammate name.' },
        space: { type: 'string', description: 'Project space (must match scoped key).' },
      },
      required: ['task'],
    },
  },
  {
    name: 'search',
    description: 'Search shared project memory for past dead ends, fixes, decisions, or outages before trying a fix.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Error message, file name, or symptom.' },
        kind: { type: 'string', enum: ['dead_end', 'skill', 'decision', 'incident', 'note'] },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  {
    name: 'remember',
    description:
      'Record a dead end (failed fix), learned skill (enters Review queue when Review Mode is ON), decision, or incident in the shared project space.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['dead_end', 'skill', 'decision', 'incident', 'note'] },
        title: { type: 'string' },
        content: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        errorCode: { type: 'string' },
        fixCommand: { type: 'string' },
        tool: { type: 'string' },
        teammate: { type: 'string' },
      },
      required: ['kind', 'title', 'content'],
    },
  },
  {
    name: 'correct',
    description: 'Mark a previous fix or memory as superseded when it stops working, and save the replacement.',
    inputSchema: {
      type: 'object',
      properties: {
        old_id: { type: 'string', description: 'ID of the memory entry that stopped working.' },
        title: { type: 'string' },
        content: { type: 'string', description: 'Updated working fix.' },
        reason: { type: 'string', description: 'Why the old fix stopped working.' },
        tool: { type: 'string' },
        teammate: { type: 'string' },
      },
      required: ['old_id', 'content'],
    },
  },
  {
    name: 'forget',
    description: 'Remove an obsolete memory entry by ID.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'fetch',
    description: 'Fetch full details of a specific memory or handoff by ID.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'ask',
    description: 'Ask a question answered strictly from shared project memory with source citations.',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string' } },
      required: ['question'],
    },
  },
  {
    name: 'list_memories',
    description: 'List memories in the shared project space, optionally filtered by kind or status.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string' },
        status: { type: 'string' },
      },
    },
  },
  {
    name: 'handoff',
    description: 'Save an end-of-session handoff containing done, next, and broken items for the next agent in any tool.',
    inputSchema: {
      type: 'object',
      properties: {
        done: { type: 'array', items: { type: 'string' } },
        next: { type: 'array', items: { type: 'string' } },
        broken: { type: 'array', items: { type: 'string' } },
        summary: { type: 'string' },
        tool: { type: 'string' },
        teammate: { type: 'string' },
      },
      required: ['done', 'next', 'broken'],
    },
  },
  {
    name: 'on_call_match',
    description: 'Match an incoming production alert against past incident memories and return the fix step.',
    inputSchema: {
      type: 'object',
      properties: { alert: { type: 'string' } },
      required: ['alert'],
    },
  },
];

function checkAccess(args = {}) {
  if (!configuredKey) return { ok: true, teammate: args.teammate || 'MCP Agent', tool: args.tool || 'mcp' };
  const auth = store.verifyKey(configuredKey, args.space || requestedSpace);
  if (!auth.ok) return auth;
  return { ok: true, teammate: auth.keyRecord.teammate, tool: args.tool || auth.keyRecord.defaultTool };
}

async function handleToolCall(name, args = {}) {
  store.load(); // Pick up latest edits made from dashboard or sibling agents
  const access = checkAccess(args);
  if (!access.ok) {
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({ error: access.error, status: access.status }, null, 2) }],
    };
  }

  let result;
  switch (name) {
    case 'briefing':
      result = await adapter.briefing(args.task, { tool: access.tool, teammate: access.teammate });
      break;
    case 'search':
      result = await adapter.search(args.query, { kind: args.kind || null, limit: args.limit || 8 });
      break;
    case 'remember':
      result = (
        await adapter.remember({
          ...args,
          tool: args.tool || access.tool,
          teammate: args.teammate || access.teammate,
        })
      ).entry;
      break;
    case 'correct':
      result = await adapter.correct(args.old_id, {
        ...args,
        tool: args.tool || access.tool,
        teammate: args.teammate || access.teammate,
      });
      break;
    case 'forget':
      result = await adapter.forget(args.id, access.teammate, access.tool);
      break;
    case 'fetch':
      result = await adapter.fetch(args.id);
      break;
    case 'ask':
      result = await adapter.ask(args.question);
      break;
    case 'list_memories':
      result = await adapter.listMemories({ kind: args.kind || null, status: args.status || null });
      break;
    case 'handoff':
      result = (
        await adapter.handoff({
          ...args,
          tool: args.tool || access.tool,
          teammate: args.teammate || access.teammate,
        })
      ).entry;
      break;
    case 'on_call_match':
      result = store.onCallMatch(args.alert);
      break;
    default:
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
      };
  }

  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
  };
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

// Serialize incoming JSON-RPC requests so responses stay strictly ordered
// and concurrent writes never race on the shared JSON store file.
let queue = Promise.resolve();

rl.on('line', (line) => {
  // The whole body is wrapped in try/catch and the queue promise is never
  // allowed to settle as rejected: `.then(fn)` with no rejection handler
  // would otherwise skip `fn` forever once any single line throws, silently
  // wedging every request queued after it (and, since nothing would ever
  // catch that rejection, crashing the process via unhandledRejection).
  queue = queue.then(async () => {
    try {
      const trimmed = line.trim();
      if (!trimmed) return;

      let req;
      try {
        req = JSON.parse(trimmed);
      } catch {
        return;
      }

      const { id, method, params } = req;
      if (method === 'notifications/initialized') return;

      if (method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: {
              name: 'relaymem-geniffy-mcp',
              version: '1.1.0',
            },
          },
        });
        return;
      }

      if (method === 'tools/list') {
        send({
          jsonrpc: '2.0',
          id,
          result: { tools: TOOLS },
        });
        return;
      }

      if (method === 'tools/call') {
        try {
          const toolResult = await handleToolCall(params?.name, params?.arguments || {});
          send({ jsonrpc: '2.0', id, result: toolResult });
        } catch (err) {
          send({
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: err.message }],
            },
          });
        }
        return;
      }

      if (id !== undefined) {
        send({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    } catch (err) {
      // Last-resort guard: an unexpected throw anywhere above must not wedge
      // or crash the serialized queue. Report it as a JSON-RPC error when we
      // have an id to reply to, and keep the queue alive either way.
      try {
        const id = JSON.parse(line)?.id;
        if (id !== undefined) {
          send({ jsonrpc: '2.0', id, error: { code: -32603, message: `Internal error: ${err.message}` } });
        }
      } catch {
        // line wasn't valid JSON or had no id — nothing we can report to
      }
    }
  });
});
