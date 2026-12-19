// EduSync AI helper: reads syllabi, drafts learning intentions, schemes of work,
// slides and event plans. The browser never sees the Claude API key; it calls
// this function with the signed-in user's token, and only members of a school
// may use it.
//
// Request:  { prompt: string, images?: [{ media_type, data(base64) }], tier?: "default" | "complex" }
// Response: { result: <parsed JSON> } or { error: string }

import Anthropic from "npm:@anthropic-ai/sdk@1.23.0";
import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-opus-5-5";
const MAX_PROMPT_CHARS = 400_000;
const MAX_IMAGES = 8;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const SYSTEM =
  "You help teachers and administrators at a school in the Maldives inside the EduSync school app. " +
  "Answer with one JSON value only: no prose before or after it, and no code fences.";

// Pull the JSON value out of the model's text, tolerating stray fences.
function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch (_) {
    const starts = [t.indexOf("{"), t.indexOf("[")].filter((i) => i >= 0);
    if (!starts.length) throw new Error("Claude did not return JSON");
    const s = Math.min(...starts);
    const e = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    return JSON.parse(t.slice(s, e + 1));
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Use POST" }, 405);

  // Who is asking? The Supabase client checks the user's token.
  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const { data: userData, error: userErr } = await sb.auth.getUser();
  if (userErr || !userData?.user) return reply({ error: "Sign in first" }, 401);
  const { count } = await sb.from("members").select("school_id", { count: "exact", head: true }).eq("user_id", userData.user.id);
  if (!count) return reply({ error: "Only members of a school can use this" }, 403);

  let body: { prompt?: string; images?: { media_type: string; data: string }[]; tier?: string };
  try {
    body = await req.json();
  } catch (_) {
    return reply({ error: "Send JSON" }, 400);
  }
  const prompt = String(body.prompt ?? "");
  if (!prompt) return reply({ error: "Empty prompt" }, 400);
  if (prompt.length > MAX_PROMPT_CHARS) return reply({ error: "This text is too long to read in one go" }, 413);
  const images = (body.images ?? []).slice(0, MAX_IMAGES);

  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    ...images.map((im) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: im.media_type as "image/png", data: im.data },
    })),
    { type: "text", text: prompt },
  ];

  const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the function's secrets
  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      system: SYSTEM,
      output_config: { effort: body.tier === "complex" ? "high" : "medium" },
      // If a safety check declines the request, the API retries it on a suitable model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content }],
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") return reply({ error: "Claude declined this request" }, 422);
    if (msg.stop_reason === "max_tokens") return reply({ error: "The answer was too long; try a shorter section" }, 422);
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return reply({ result: parseJson(text) });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return reply({ error: "Claude is busy, try again in a minute" }, 429);
    if (e instanceof Anthropic.AuthenticationError) return reply({ error: "The Claude API key is missing or wrong" }, 500);
    if (e instanceof Anthropic.APIError) return reply({ error: `Claude API error ${e.status ?? ""}: ${e.message}` }, 502);
    return reply({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
