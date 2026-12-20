/**
 * Settings for Drive knowledge, read from the environment. With GOOGLE_DRIVE_SA_JSON missing the feature stays off
 * and the app starts normally; `missing` names what to add on Railway.
 */
const DEFAULT_FOLDERS = [
  '1E_ifnlgxCdRtA302dRLLdNQOU4V7ecGQ', // "DPR Related"
  '12zXPPFS4A2GX60fcDa0uyQnfh-zXQtFx', // "Hospital Related"
];

const num = (v, d, min = 0) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? n : d;
};

function knowledgeConfig(env = process.env) {
  const key = String(env.GOOGLE_DRIVE_SA_JSON || '').trim();
  const folders = String(env.KNOWLEDGE_FOLDERS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const off = String(env.KNOWLEDGE_ENABLED || '').trim().toLowerCase() === 'false';
  const missing = [];
  if (!key) missing.push('GOOGLE_DRIVE_SA_JSON');
  return {
    key,
    folders: folders.length ? folders : DEFAULT_FOLDERS,
    businessMatch: String(env.KNOWLEDGE_BUSINESS_MATCH || '%health%care%').trim(),
    syncMinutes: Math.max(1, num(env.KNOWLEDGE_SYNC_MINUTES, 20, 1)),
    embedModel: String(env.OPENAI_EMBED_MODEL || 'text-embedding-3-small').trim(),
    visionMaxPerRun: Math.floor(num(env.KNOWLEDGE_VISION_MAX_PER_RUN, 40)),
    maxFileMb: num(env.KNOWLEDGE_MAX_FILE_MB, 25, 1),
    disabledByEnv: off,
    missing,
    enabled: !off && missing.length === 0,
  };
}

// Prices in US dollars per 1M tokens. These are estimates for the cost log: check them against OpenAI's price page.
// The defaults are gpt-4o-mini and text-embedding-3-small; change the OPENAI_PRICE_* variables when you change models.
function prices(env = process.env) {
  const chatIn = num(env.OPENAI_PRICE_CHAT_IN, 0.15);
  const chatOut = num(env.OPENAI_PRICE_CHAT_OUT, 0.6);
  return {
    chat: { in: chatIn, out: chatOut },
    vision: { in: num(env.OPENAI_PRICE_VISION_IN, chatIn), out: num(env.OPENAI_PRICE_VISION_OUT, chatOut) },
    embed: { in: num(env.OPENAI_PRICE_EMBED, 0.02), out: 0 },
  };
}

/** Estimated dollars for one call. kind: 'chat' | 'vision' | 'embed'. */
function costOf(kind, tokensIn, tokensOut, env = process.env) {
  const p = prices(env)[kind] || prices(env).chat;
  return (tokensIn * p.in + tokensOut * p.out) / 1e6;
}

module.exports = { knowledgeConfig, prices, costOf, DEFAULT_FOLDERS };
