// POST /mcp: the hosted MCP server (Streamable HTTP, stateless). Tools live in src/mcp/. They run as the person the
// agent token belongs to, with the web app's own permission checks. Mounted only when MCP is on.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { userForAccessToken } = require('../services/agentAccess');
const { serverFor } = require('../mcp');
const { openCors } = require('./agentOAuth');

module.exports = function mcpRoute(config) {
  const router = express.Router();
  const { base } = config;
  const challenge = `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;

  const signedIn = async (req, res, next) => {
    try {
      const header = req.get('authorization') || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const user = token ? await userForAccessToken(config, token) : null;
      if (!user) {
        res.set('WWW-Authenticate', token ? `${challenge}, error="invalid_token"` : challenge);
        return res.status(401).json({ error: 'invalid_token', error_description: 'Connect TaskHub in your AI app to sign in.' });
      }
      req.agentUser = user;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  // /mcp sits outside /api, so it has its own limits: per address before sign-in, per person after.
  const perAddress = rateLimit({ windowMs: 15 * 60 * 1000, max: 1200, standardHeaders: true, legacyHeaders: false });
  const perPerson = rateLimit({ windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `a:${req.agentUser.id}` });

  router.post('/mcp', openCors, perAddress, signedIn, perPerson, express.json({ limit: '100kb' }), async (req, res, next) => {
    try {
      const server = serverFor(req.agentUser, base, config);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err);
    }
  });

  // No sessions and no server-sent stream, so there is nothing to GET or DELETE.
  router.all('/mcp', openCors, signedIn, (req, res) => res.set('Allow', 'POST').status(405).json({ error: 'Use POST.' }));
  return router;
};
