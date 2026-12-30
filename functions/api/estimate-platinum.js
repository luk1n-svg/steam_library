const GEMINI_TIMEOUT_MS = 18000;

export async function onRequestPost(context) {
  const { request, env } = context;

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };

  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...corsHeaders
      }
    });

  try {
    const body = await request.json().catch(() => ({}));
    const appId = Number(body?.appId || 0);
    const gameName = String(body?.gameName || '').trim();

    if (!gameName) {
      return jsonResponse({ error: 'Chybí gameName', source: 'fallback', groundingSources: [] }, 400);
    }

    const apiKey = env?.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        {
          error: 'Chybí GEMINI_API_KEY v prostředí Cloudflare.',
          code: 'MISSING_GEMINI_API_KEY',
          source: 'fallback',
          groundingSources: []
        },
        500
      );
    }

    const model = env?.GEMINI_MODEL || 'gemini-2.5-flash';
    const endpoint =
      `https://generativelanguage.googleapis.com/v1beta/models/` +
      `${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const prompt = [
      `Find the realistic total hours needed to get 100% achievements / completionist (platinum) for the Steam game "${gameName}"${appId ? ` (Steam AppID: ${appId})` : ''}.`,
      `Use web search (prefer HowLongToBeat "Completionist", TrueAchievements, PSNProfiles, Steam community guides).`,
      `Return ONLY a raw JSON object with NO markdown fences and NO extra text:`,
      `{`,
      `  "hours": <single positive number representing total completionist hours from scratch>,`,
      `  "source": "<primary source name, e.g. HowLongToBeat, TrueAchievements, PSNProfiles>",`,
      `  "range_found": "<short range string if found, e.g. 28-35 h, otherwise same as hours like ~32 h>",`,
      `  "note": "<very short note in Czech about DLCs/multiplayer/grind if relevant, max 120 chars>"`,
      `}`,
      `If the game has no reliable completionist data, return {"hours": null, "source": "fallback", "range_found": null, "note": "Nenalezen spolehlivý odhad"}.`
    ].join('\n');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

    let geminiRes;
    try {
      geminiRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: {
            temperature: 0.1
          }
        })
      });
    } finally {
      clearTimeout(timer);
    }

    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => '');
      return jsonResponse(
        {
          error: `Gemini API chyba (${geminiRes.status})`,
          detail: errText.slice(0, 300),
          source: 'fallback',
          groundingSources: []
        },
        502
      );
    }

    const geminiData = await geminiRes.json();
    const candidate = geminiData?.candidates?.[0];
    const groundingChunks = candidate?.groundingMetadata?.groundingChunks || [];
    const groundingSources = [
      ...new Set(
        groundingChunks
          .map((ch) => ch?.web?.uri || ch?.retrievedContext?.uri || '')
          .map((u) => String(u).trim())
          .filter(Boolean)
      )
    ];

    const rawText = (candidate?.content?.parts || [])
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('\n')
      .trim();

    if (!rawText) {
      return jsonResponse({ error: 'Prázdná odpověď z Gemini', source: 'fallback', groundingSources }, 502);
    }

    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return jsonResponse(
        {
          error: 'Odpověď neobsahuje validní JSON objekt',
          raw: cleaned.slice(0, 200),
          source: 'fallback',
          groundingSources
        },
        502
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      return jsonResponse(
        {
          error: 'Nepodařilo se zparsovat JSON z Gemini',
          raw: jsonMatch[0].slice(0, 200),
          source: 'fallback',
          groundingSources
        },
        502
      );
    }

    const rawHours = Number(parsed?.hours ?? parsed?.completionist_hours ?? parsed?.hours_100);
    if (!Number.isFinite(rawHours) || rawHours <= 0 || rawHours > 5000) {
      return jsonResponse(
        {
          error: 'Neplatná hodnota hodin z Gemini',
          hours: null,
          source: 'fallback',
          range_found: null,
          note: String(parsed?.note || 'Nenalezen spolehlivý odhad').slice(0, 120),
          groundingSources
        },
        200
      );
    }

    const hours = Math.round(rawHours * 2) / 2;
    const source = String(parsed?.source || '').trim() || 'Gemini Search';
    const rangeFound = String(parsed?.range_found || '').trim() || `~${hours} h`;
    const note = String(parsed?.note || '').trim().slice(0, 120);

    return jsonResponse({
      appId: appId || null,
      gameName,
      hours,
      completionist_hours: hours,
      source,
      range_found: rangeFound,
      note,
      groundingSources
    });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return jsonResponse(
      {
        error: isTimeout ? 'Vypršel časový limit při volání Gemini API' : (err?.message || 'Neočekávaná chyba serveru'),
        source: 'fallback',
        groundingSources: []
      },
      isTimeout ? 504 : 500
    );
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    }
  });
}
