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
};

export const isSupabaseConfigured = Boolean(env.supabaseUrl && env.supabaseAnonKey);

/** True when an AI provider is configured. Drafting is simply hidden/disabled otherwise. */
export const isAiConfigured = Boolean(env.aiApiKey);

/** True unless a live Paystack key is configured. */
export const isTestMode = !env.paystackSecret.startsWith("sk_live_");
