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
      `"${gameName}" howlongtobeat completionist OR trueachievements OR psnprofiles hours to 100%`;

    if (!gameName) {
      return new Response(
        JSON.stringify({ error: "Chybí název hry (gameName)." }),
        { status: 400, headers: corsHeaders }
      );
    }

    const apiKey = env?.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({
          error: "Na serveru chybí GEMINI_API_KEY v runtime environmentu.",
          code: "MISSING_GEMINI_API_KEY",
        }),
        { status: 500, headers: corsHeaders }
      );
    }

    const prompt = [
      `Use Google Search to find the real completionist / 100% achievements / Platinum Trophy playtime for the video game "${gameName}".`,
      `Search query: ${searchQuery}`,
      `Prioritize HowLongToBeat "Completionist", TrueAchievements, PSNProfiles, or Steam completion guides.`,
      ``,
      `Rules:`,
      `- Ignore Main Story and Main + Extras times.`,
      `- If only a range is reported, compute its midpoint (rounded to 0.5h).`,
<<<<<<< HEAD
      `- Do NOT invent a fallback number if no source matches; return hours: null.`,
      `- Return ONLY a raw JSON object with keys: source, range_found, hours, note.`,
=======
      `- Do NOT invent a round fallback number if no source matches.`,
      `- Return ONLY a raw JSON object with keys: source, range_found, hours, note.`,
      `Example schema: {"source":"HowLongToBeat","range_found":"45-55 h","hours":50,"note":"Stručně česky"}`
>>>>>>> 7dcfb5f7b4965ba8106675f8ec0af714b43b8045
    ].join("\n");

    const model = env?.GEMINI_MODEL || "gemini-2.5-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const geminiRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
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
        try {
          parsed = JSON.parse(match[0]);
        } catch {
          parsed = null;
        }
      }
    }

    const rawHours = parsed?.hours;
<<<<<<< HEAD
    const numericHours =
      typeof rawHours === "number"
        ? rawHours
        : Number(String(rawHours ?? "").replace(",", "."));
    const validHours =
      Number.isFinite(numericHours) && numericHours > 0
        ? Math.round(numericHours * 10) / 10
        : null;

    const groundingChunks =
      geminiData?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
=======
    const numericHours = typeof rawHours === "number" ? rawHours : Number(String(rawHours ?? "").replace(",", "."));
    const validHours = Number.isFinite(numericHours) && numericHours > 0
      ? Math.round(numericHours * 10) / 10
      : null;

    const groundingChunks = geminiData?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
>>>>>>> 7dcfb5f7b4965ba8106675f8ec0af714b43b8045
    const groundingSources = groundingChunks
      .map((c) => c?.web?.uri || c?.web?.title)
      .filter(Boolean)
      .slice(0, 5);

    return new Response(
      JSON.stringify({
        gameName,
        query: searchQuery,
        model,
        source: typeof parsed?.source === "string" ? parsed.source : "",
        range_found: typeof parsed?.range_found === "string" ? parsed.range_found : "",
        hours: validHours,
        note: typeof parsed?.note === "string" ? parsed.note : "",
        groundingSources,
        rawPreview: validHours === null ? rawText.slice(0, 400) : undefined,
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
