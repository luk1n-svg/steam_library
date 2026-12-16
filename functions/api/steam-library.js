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
    const profileInput = (body.profileUrl || "").trim();

    if (!profileInput) {
      return new Response(
        JSON.stringify({ error: "Zadej prosím odkaz na Steam profil nebo SteamID64." }),
        { status: 400, headers: corsHeaders }
      );
    }

    const apiKey = env.STEAM_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "Na serveru chybí nastavený STEAM_API_KEY v Environment Variables." }),
        { status: 500, headers: corsHeaders }
      );
    }

    let steamId64 = null;
    let vanityName = null;

    if (/^\d{17}$/.test(profileInput)) {
      steamId64 = profileInput;
    } else {
      const profilesMatch = profileInput.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
      const idMatch = profileInput.match(/steamcommunity\.com\/id\/([^\/\?\s]+)/i);

      if (profilesMatch) {
        steamId64 = profilesMatch[1];
      } else if (idMatch) {
        vanityName = idMatch[1];
      } else if (!profileInput.includes("/") && !profileInput.includes(".")) {
        vanityName = profileInput;
      } else {
        return new Response(
          JSON.stringify({ error: "Neplatný formát odkazu. Použij např. https://steamcommunity.com/id/tvoje_jmeno" }),
          { status: 400, headers: corsHeaders }
        );
      }
    }

    if (!steamId64 && vanityName) {
      const resolveUrl = `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v0001/?key=${apiKey}&vanityurl=${encodeURIComponent(vanityName)}`;
      const resolveRes = await fetch(resolveUrl);
      const resolveData = await resolveRes.json();

      if (resolveData?.response?.success === 1) {
        steamId64 = resolveData.response.steamid;
      } else {
        return new Response(
          JSON.stringify({ error: `Steam profil "${vanityName}" nebyl nalezen. Zkontroluj překlepy v odkazu.` }),
          { status: 404, headers: corsHeaders }
        );
      }
    }

    const gamesUrl = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${apiKey}&steamid=${steamId64}&include_appinfo=1&include_played_free_games=1&format=json`;
    const gamesRes = await fetch(gamesUrl);
    const gamesData = await gamesRes.json();

    const rawGames = gamesData?.response?.games;

    if (!rawGames || rawGames.length === 0) {
      return new Response(
        JSON.stringify({
          error: "Knihovna je prázdná nebo soukromá. V nastavení soukromí na Steamu nastav 'Detaily o hrách' na Veřejné.",
        }),
        { status: 403, headers: corsHeaders }
      );
    }

    const formattedGames = rawGames
      .map((g) => ({
        app_id: g.appid,
        name: g.name,
        playtime_hours: Math.round((g.playtime_forever / 60) * 10) / 10,
        achievements_unlocked: 0,
        achievements_total: 0,
      }))
      .sort((a, b) => b.playtime_hours - a.playtime_hours);

    // Stažení achievementů pro až 40 nejhranějších her (kvůli limitu sub-requestů v Cloudflare)
    const playedGames = formattedGames.filter((g) => g.playtime_hours > 0).slice(0, 40);
    const batchSize = 10;

    for (let i = 0; i < playedGames.length; i += batchSize) {
      const batch = playedGames.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (game) => {
          try {
            const achUrl = `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${game.app_id}&key=${apiKey}&steamid=${steamId64}`;
            const achRes = await fetch(achUrl);
            if (!achRes.ok) return;

            const achData = await achRes.json();
            const achievements = achData?.playerstats?.achievements;

            if (Array.isArray(achievements) && achievements.length > 0) {
              game.achievements_total = achievements.length;
              game.achievements_unlocked = achievements.filter((a) => a.achieved === 1).length;
            }
          } catch (_) {
            // Hra nemá statistiky/achievementy nebo je API nedostupné -> zůstane 0 / 0
          }
        })
      );
    }

    return new Response(
      JSON.stringify({
        steamId: steamId64,
        totalCount: formattedGames.length,
        games: formattedGames,
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Chyba při komunikaci se servery Steamu: " + err.message }),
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
