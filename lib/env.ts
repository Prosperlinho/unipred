export const env = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
  paystackSecret: process.env.PAYSTACK_SECRET_KEY ?? "",
  // Any OpenAI-compatible chat completions API: OpenAI, OpenRouter, Groq,
  // Gemini's compatibility endpoint, Together, a local server, etc.
  aiApiKey: process.env.AI_API_KEY ?? "",
  aiBaseUrl: process.env.AI_BASE_URL ?? "https://api.openai.com/v1",
  aiModel: process.env.AI_MODEL ?? "gpt-4o-mini",
  // Anthropic Claude (preferred when set; falls back to AI_* provider above)
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? "",
  // Drafting stays on Haiku by default to save credits (key capped at $50).
  anthropicModel: process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5",
  // WhatsApp conversation runs Sonnet per owner request. Note Sonnet is
  // slower and pricier than Haiku, so the bot keeps a low token cap and
  // a short timeout with a plain fallback. Override to revert to Haiku:
  // ANTHROPIC_BOT_MODEL=claude-haiku-4-5
  anthropicBotModel: process.env.ANTHROPIC_BOT_MODEL ?? "claude-sonnet-4-5",
};

export const isSupabaseConfigured = Boolean(env.supabaseUrl && env.supabaseAnonKey);

/** True when an AI provider is configured. Drafting is simply hidden/disabled otherwise. */
export const isAiConfigured = Boolean(env.anthropicApiKey || env.aiApiKey);

/** True unless a live Paystack key is configured. */
export const isTestMode = !env.paystackSecret.startsWith("sk_live_");

/** Model name recorded on drafts: Claude when its key is set, else AI_MODEL. */
export const activeAiModel = env.anthropicApiKey ? env.anthropicModel : env.aiModel;
