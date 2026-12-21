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
    const searchQuery = String(body?.query || `"${gameName}" all achievements time`).trim();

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
      `Vyhledej a odhadni celkový čas potřebný na 100% achievementy / platinu pro hru na základě dotazu: ${searchQuery}`,
      "Vrať POUZE platný JSON objekt (bez markdown bloků) ve tvaru:",
      '{"hours": <číslo v hodinách nebo null>, "note": "<stručné shrnutí zdroje/rozsahu česky>"}',
      "Pokud je uveden rozsah (např. 40-60 h), použij střed nebo konzervativní odhad v hodinách."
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
      parsed = JSON.parse(rawText);
    } catch {
      const match = rawText.match(/\{[\s\S]*\}/);
      if (match) parsed = JSON.parse(match[0]);
    }

    const hours = Number(parsed?.hours);
    const validHours = Number.isFinite(hours) && hours > 0 ? Math.round(hours * 10) / 10 : null;

    return new Response(
      JSON.stringify({
        gameName,
        query: searchQuery,
        hours: validHours,
        note: typeof parsed?.note === "string" ? parsed.note : "",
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
