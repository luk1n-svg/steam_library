export async function onRequestPost(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };

  try {
    const body = await request.json();
    const gameName = String(body?.gameName || "").trim();
    const customQuery = String(body?.query || "").trim();
    const searchQuery =
      customQuery ||
      `"${gameName}" completionist howlongtobeat OR platinum trophy guide hours`;

    if (!gameName) {
      return new Response(
        JSON.stringify({ error: "Chybí název hry (gameName)." }),
        { status: 400, headers: corsHeaders }
      );
    }

    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "Na serveru chybí GEMINI_API_KEY v Environment Variables." }),
        { status: 500, headers: corsHeaders }
      );
    }

    const prompt = [
      `Find the average time to achieve 100% achievements / Platinum Trophy for the video game "${gameName}".`,
      `Search query: ${searchQuery}`,
      `Check specifically:`,
      `- HowLongToBeat "Completionist" time`,
      `- Trophy/Achievement guides (PSNProfiles, PowerPyx, TrueAchievements, Steam guides) "Approximate amount of time to platinum"`,
      ``,
      `STRICT RULES:`,
      `- IGNORE "Main Story" and "Main + Sides/Extras" times completely.`,
      `- If a guide gives a range (e.g. 30-35 hours), pick the upper-middle value (e.g. 32.5 or 33).`,
      `- Do NOT guess a default value like 30.`,
      `- If you genuinely cannot find any completionist/platinum time, return null for hours.`,
      ``,
      `Return ONLY valid JSON (no markdown, no extra text):`,
      `{"source": "<site name e.g. HowLongToBeat/PSNProfiles>", "range_found": "<e.g. 30-35 h>", "hours": <number or null>, "note": "<brief Czech summary>"}`
    ].join("\n");

    const model = env.GEMINI_MODEL || "gemini-2.5-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const geminiRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: {
          temperature: 0.2,
        },
      }),
    });

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return new Response(
        JSON.stringify({ error: `Gemini API chyba (${geminiRes.status}): ${errText}` }),
        { status: 502, headers: corsHeaders }
      );
    }

    const geminiData = await geminiRes.json();
    const rawText =
      geminiData?.candidates?.[0]?.content?.parts
        ?.map((p) => p?.text || "")
        .join("")
        .trim() || "";

    let parsed = null;
    try {
      const cleaned = rawText.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
      parsed = JSON.parse(cleaned);
    } catch {
      const match = rawText.match(/\{[\s\S]*\}/);
      if (match) {
        parsed = JSON.parse(match[0]);
      }
    }

    const hours = Number(parsed?.hours);
    const validHours = Number.isFinite(hours) && hours > 0 ? Math.round(hours * 10) / 10 : null;

    return new Response(
      JSON.stringify({
        gameName,
        query: searchQuery,
        source: typeof parsed?.source === "string" ? parsed.source : "",
        range_found: typeof parsed?.range_found === "string" ? parsed.range_found : "",
        hours: validHours,
        note: typeof parsed?.note === "string" ? parsed.note : "",
        rawPreview: validHours === null ? rawText.slice(0, 300) : undefined,
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Chyba při výpočtu AI odhadu: " + err.message }),
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}
