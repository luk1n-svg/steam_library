const STEAM_TIMEOUT_MS = 8000;

async function fetchJsonWithTimeout(url, timeoutMs = STEAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8'
  };

  try {
    const body = await request.json().catch(() => ({}));
    const profileInput = String(body?.profileUrl || '').trim();

    if (!profileInput) {
      return new Response(
        JSON.stringify({ error: 'Zadej prosím odkaz na Steam profil nebo SteamID64.' }),
        { status: 400, headers: corsHeaders }
      );
    }

    const apiKey = env?.STEAM_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: 'Na serveru chybí nastavený STEAM_API_KEY v Environment Variables.' }),
        { status: 500, headers: corsHeaders }
      );
    }

    let steamId64 = null;
    let vanityName = null;

    if (/^\d{17}$/.test(profileInput)) {
      steamId64 = profileInput;
    } else {
      const profilesMatch = profileInput.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
      const idMatch = profileInput.match(/steamcommunity\.com\/id\/([^/?\s]+)/i);

      if (profilesMatch) {
        steamId64 = profilesMatch[1];
      } else if (idMatch) {
        vanityName = idMatch[1];
      } else if (!profileInput.includes('/') && !profileInput.includes('.')) {
        vanityName = profileInput;
      } else {
        return new Response(
          JSON.stringify({ error: 'Neplatný formát odkazu. Použij např. https://steamcommunity.com/id/tvoje_jmeno' }),
          { status: 400, headers: corsHeaders }
        );
      }
    }

    if (!steamId64 && vanityName) {
      const resolveUrl =
        `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v0001/` +
        `?key=${encodeURIComponent(apiKey)}&vanityurl=${encodeURIComponent(vanityName)}`;
      const resolveData = await fetchJsonWithTimeout(resolveUrl);

      if (resolveData?.response?.success === 1 && resolveData?.response?.steamid) {
        steamId64 = String(resolveData.response.steamid);
      } else {
        return new Response(
          JSON.stringify({ error: `Steam profil "${vanityName}" nebyl nalezen. Zkontroluj překlepy v odkazu.` }),
          { status: 404, headers: corsHeaders }
        );
      }
    }

    const gamesUrl =
      `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/` +
      `?key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId64)}` +
      `&include_appinfo=1&include_played_free_games=1&format=json`;
    const gamesData = await fetchJsonWithTimeout(gamesUrl);
    const rawGames = gamesData?.response?.games;

    if (!Array.isArray(rawGames) || rawGames.length === 0) {
      return new Response(
        JSON.stringify({
          error: "Knihovna je prázdná nebo soukromá. V nastavení soukromí na Steamu nastav 'Detaily o hrách' na Veřejné."
        }),
        { status: 403, headers: corsHeaders }
      );
    }

    const formattedGames = rawGames
      .map((g) => ({
        app_id: Number(g.appid),
        name: g.name || `App ${g.appid}`,
        playtime_hours: Math.round((Number(g.playtime_forever || 0) / 60) * 10) / 10,
        achievements_unlocked: 0,
        achievements_total: 0,
        last_achievement_at: null
      }))
      .sort((a, b) => b.playtime_hours - a.playtime_hours);

    // Limit na 35 her kvůli rozpočtu sub-requestů v Cloudflare Workers
    const playedGames = formattedGames.filter((g) => g.playtime_hours > 0).slice(0, 35);
    const batchSize = 10;

    for (let i = 0; i < playedGames.length; i += batchSize) {
      const batch = playedGames.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (game) => {
          try {
            const achUrl =
              `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/` +
              `?appid=${game.app_id}&key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId64)}`;
            const achData = await fetchJsonWithTimeout(achUrl, 5000);
            const achievements = achData?.playerstats?.achievements;

            if (Array.isArray(achievements) && achievements.length > 0) {
              let unlockedCount = 0;
              let maxUnlockTime = 0;

              for (const ach of achievements) {
                if (Number(ach?.achieved) === 1 || ach?.achieved === true) {
                  unlockedCount += 1;
                  const ts = Number(ach?.unlocktime || 0);
                  if (ts > maxUnlockTime) maxUnlockTime = ts;
                }
              }

              game.achievements_total = achievements.length;
              game.achievements_unlocked = unlockedCount;
              game.last_achievement_at =
                maxUnlockTime > 0 ? new Date(maxUnlockTime * 1000).toISOString() : null;
            }
          } catch {
            // Hra nemá veřejné achievementy nebo vypršel limit -> zůstane 0 / 0
          }
        })
      );
    }

    return new Response(
      JSON.stringify({
        steamId: steamId64,
        totalCount: formattedGames.length,
        games: formattedGames
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: 'Chyba při komunikaci se servery Steamu: ' + (err?.message || 'Neznámá chyba') }),
      { status: 500, headers: corsHeaders }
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
