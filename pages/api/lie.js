// pages/api/lie.js
// Server-side route — API key stays secret, never exposed to browser

import Anthropic from "@anthropic-ai/sdk";
import { getDaysUntilElection, getTopicForDay } from "../../lib/constants";

// Cache: stores today's lie and a history of shown lies to avoid repeats
let cache = null;
let shownQuotes = [];

const LIE_SCHEMA = {
  type: "object",
  properties: {
    quote: { type: "string" },
    context: { type: "string" },
    verdict: { type: "string" },
    rating: { type: "string" },
    source: { type: "string" },
  },
  required: ["quote", "context", "verdict", "rating", "source"],
  additionalProperties: false,
};

function todayKey() {
  return new Date().toISOString().slice(0, 10); // "2026-05-29"
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const forceRefresh = req.query.refresh === "1";
  const today = todayKey();

  // Serve cached lie for today (unless force-refresh requested)
  if (!forceRefresh && cache && cache.date === today) {
    res.setHeader("X-Cache", "HIT");
    return res.status(200).json(cache.data);
  }

  const daysLeft = getDaysUntilElection();
  const topic = getTopicForDay(daysLeft);

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const message = await client.beta.messages.create({
      model: "claude-sonnet-5-5",
      // Thinking is on by default on Claude Sonnet 5.5 and counts toward max_tokens.
      max_tokens: 16000,
      output_config: {
        effort: "medium",
        // Structured outputs guarantee a valid JSON reply in this shape.
        format: { type: "json_schema", schema: LIE_SCHEMA },
      },
      // If the model declines, the API retries the request on a fallback model it picks.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: `You are a political fact-checker specializing in documenting false or misleading statements made by Donald Trump during his political career and presidencies. You present verified, documented falsehoods with citations. Be concise, factual, and cite real documented instances only. Never invent quotes — only reference statements that were actually fact-checked and documented by reputable sources like PolitiFact, Washington Post Fact Checker, or FactCheck.org.`,
      messages: [
        {
          role: "user",
          content: `Days until 2028 election: ${daysLeft}. Topic: ${topic.name}
${shownQuotes.length > 0 ? `\nDo not repeat any of these already-shown quotes:\n${shownQuotes.map((q, i) => `${i + 1}. "${q}"`).join("\n")}\nPick a different documented falsehood.\n` : ""}
Pick one documented false statement Trump made on this topic and fill in:
- quote: the exact words, or a close paraphrase
- context: when and where he said it (1-2 sentences)
- verdict: the factual truth (2-3 sentences)
- rating: the fact-checker's rating label, e.g. "FALSE", "PANTS ON FIRE", "MOSTLY FALSE"
- source: the fact-checking organization, e.g. PolitiFact, Washington Post Fact Checker`,
        },
      ],
    });

    if (message.stop_reason === "refusal") {
      console.error("Claude declined the request:", message.stop_details);
      return res.status(502).json({ error: "Failed to fetch today's lie. Please try again." });
    }
    if (message.stop_reason === "max_tokens") {
      console.error("Claude response hit max_tokens");
      return res.status(502).json({ error: "Failed to fetch today's lie. Please try again." });
    }

    const text = message.content.find((b) => b.type === "text")?.text;
    const lieData = {
      ...JSON.parse(text),
      topic: topic.name,
      topicEmoji: topic.emoji,
    };

    const payload = {
      ...lieData,
      daysLeft,
      topicColor: topic.color,
      generatedAt: new Date().toISOString(),
    };

    // Track shown quotes to avoid repeats (keep last 10)
    if (lieData.quote) {
      shownQuotes.push(lieData.quote);
      if (shownQuotes.length > 10) shownQuotes.shift();
    }

    // Only cache the first lie of the day (not refreshes)
    if (!forceRefresh) {
      cache = { date: today, data: payload };
    }

    res.setHeader("Cache-Control", "s-maxage=3600, stale-while-revalidate");
    res.setHeader("X-Cache", "MISS");
    return res.status(200).json(payload);
  } catch (err) {
    console.error("Anthropic API error:", err);
    return res.status(500).json({ error: "Failed to fetch today's lie. Please try again." });
  }
}
