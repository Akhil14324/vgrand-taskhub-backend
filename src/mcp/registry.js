// Registers tool definitions on an McpServer. A tool is { name, title, description, kind: 'read' | 'write',
// inputSchema, annotations, run(ctx, args), and for writes entity + action }.
//
// Writes are held to extra rules, all here so no tool can skip them:
//  - they are not registered at all unless the server switch (MCP_WRITES_ENABLED) is on AND this connection was
//    allowed to write (scope todos:write);
//  - config.writeTools (MCP_WRITE_TOOLS) is an allowlist of write tool names; null or absent means every write tool;
//  - at most 60 calls per person per 15 minutes;
//  - each runs in one database transaction together with its audit entry: an error rolls both back.
const { z } = require('zod');
const { hasScope, WRITE_SCOPE } = require('../utils/agentRules');
const { writeAudit } = require('./audit');
const { asJson, toolError } = require('./format');

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const writeHints = (extra = {}) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...extra });

const mayWrite = (config, user) => !!config.writes && hasScope(user.scope, WRITE_SCOPE);
/** Is this write tool on the allowlist? No allowlist (null / absent) means all of them. */
const toolAllowed = (config, tool) => !Array.isArray(config.writeTools) || config.writeTools.includes(tool.name);

/**
 * @param server  McpServer (or anything with registerTool(name, config, handler))
 * @param opts    { tools, user, config, deps, limiter }
 * @returns the names that were registered
 */
function registerTools(server, { tools, user, config, deps, limiter }) {
  const names = [];
  for (const tool of tools) {
    // Write tools, and tools that only make sense once writing exists (the audit trail), need the switch and the scope.
    if ((tool.kind === 'write' || tool.needsWrites) && !mayWrite(config, user)) continue;
    if (tool.kind === 'write' && !toolAllowed(config, tool)) continue;
    names.push(tool.name);
    const annotations = tool.kind === 'read' ? { ...READ, ...tool.annotations } : writeHints(tool.annotations);
    server.registerTool(tool.name, {
      title: tool.title, description: tool.description, inputSchema: tool.inputSchema || {}, annotations,
    }, async (args) => {
      try {
        const text = tool.kind === 'read'
          ? await runRead(tool, { user, deps }, args || {})
          : await runWrite(tool, { user, deps, limiter }, args || {});
        return { content: [{ type: 'text', text }] };
      } catch (err) {
        if (!err.expose) console.error(`[mcp] ${tool.name} failed:`, err.message);
        return { content: [{ type: 'text', text: err.expose ? err.message : 'TaskHub could not do that just now.' }], isError: true };
      }
    });
  }
  return names;
}

async function context({ user, deps }) {
  const actor = await deps.loadActor(user.id);
  if (!actor) throw toolError('Your TaskHub account was not found.');
  return { user, actor, d: deps };
}

async function runRead(tool, base, args) {
  const ctx = await context(base);
  const out = await tool.run(ctx, args);
  return typeof out === 'string' ? out : asJson(out);
}

async function runWrite(tool, base, args) {
  const { user, deps, limiter } = base;
  // Defence in depth: registration already left write tools out, this stops a call that arrives anyway.
  if (!hasScope(user.scope, WRITE_SCOPE)) throw toolError('This connection is read-only. Reconnect it and allow changes to use this.');
  const gate = limiter.take(user.id);
  if (!gate.ok) {
    throw toolError(`Too many changes: the limit is 60 write calls per 15 minutes. Try again in ${Math.ceil(gate.retryAfterSeconds / 60)} minute(s).`);
  }
  const ctx = await context(base);
  const audited = (client) => (entry) => writeAudit(client ? (text, params) => client.query(text, params) : deps.db.query, { user, tool: tool.name, entity: tool.entity, action: tool.action, ...entry });
  if (tool.ownTransaction) {
    // The tool runs its own transaction (restore) and writes the audit entry inside it through `audit(client, entry)`.
    const out = await tool.run({ ...ctx, audit: (client, entry) => audited(client)(entry) }, args);
    return asJson(out.data);
  }
  return deps.db.withTransaction(async () => {
    const out = await tool.run(ctx, args);
    // A call that changed nothing (it was already so) leaves no entry: there was no change to record.
    if (!out.audit.noop) await audited(null)(out.audit);
    return asJson(out.data);
  });
}

module.exports = { registerTools, mayWrite, toolAllowed, READ, writeHints, z };
