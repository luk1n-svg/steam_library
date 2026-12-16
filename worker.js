export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Content-Type": "application/json",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // 1. ENDPOINT: Import seznamu her + resolvování SteamID64
    if (url.pathname === "/api/steam-library" && request.method === "POST") {
      try {
        const body = await request.json();
        const profileInput = (body.profileUrl || "").trim();
        if (!profileInput) {
          return new Response(JSON.stringify({ error: "Zadej prosím odkaz na Steam profil." }), { status: 400, headers: corsHeaders });
        }

        const apiKey = env.STEAM_API_KEY;
        if (!apiKey) {
          return new Response(JSON.stringify({ error: "Chybí STEAM_API_KEY v nastavení Cloudflare." }), { status: 500, headers: corsHeaders });
        }

        let steamId64 = /^\d{17}$/.test(profileInput) ? profileInput : null;
        let vanityName = null;

        if (!steamId64) {
          const pMatch = profileInput.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
          const iMatch = profileInput.match(/steamcommunity\.com\/id\/([^\/\?\s]+)/i);
          if (pMatch) steamId64 = pMatch[1];
          else if (iMatch) vanityName = iMatch[1];
          else if (!profileInput.includes("/") && !profileInput.includes(".")) vanityName = profileInput;
          else return new Response(JSON.stringify({ error: "Neplatný formát odkazu na Steam profil." }), { status: 400, headers: corsHeaders });
        }

        if (!steamId64 && vanityName) {
          const res = await fetch(`https://api.steampowered.com/ISteamUser/ResolveVanityURL/v0001/?key=${apiKey}&vanityurl=${encodeURIComponent(vanityName)}`);
          const data = await res.json();
          if (data?.response?.success === 1) steamId64 = data.response.steamid;
          else return new Response(JSON.stringify({ error: `Profil "${vanityName}" nebyl nalezen.` }), { status: 404, headers: corsHeaders });
        }

        const gamesRes = await fetch(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${apiKey}&steamid=${steamId64}&include_appinfo=1&include_played_free_games=1&format=json`);
        const gamesData = await gamesRes.json();
        const rawGames = gamesData?.response?.games;

        if (!rawGames || rawGames.length === 0) {
          return new Response(JSON.stringify({ error: "Knihovna je prázdná nebo soukromá. Nastav 'Detaily o hrách' na Veřejné." }), { status: 403, headers: corsHeaders });
        }

        const games = rawGames
          .map(g => ({
            app_id: g.appid,
            name: g.name,
            playtime_hours: Math.round((g.playtime_forever / 60) * 10) / 10,
          }))
          .sort((a, b) => b.playtime_hours - a.playtime_hours);

        return new Response(JSON.stringify({ steamId: steamId64, totalCount: games.length, games }), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(JSON.stringify({ error: "Chyba Steam API: " + err.message }), { status: 500, headers: corsHeaders });
      }
    }

    // 2. ENDPOINT: Stažení achievementů pro dávku her (max. 40 na jedno volání)
    if (url.pathname === "/api/steam-achievements" && request.method === "POST") {
      try {
        const body = await request.json();
        const steamId = body.steamId;
        const appIds = Array.isArray(body.appIds) ? body.appIds.slice(0, 40) : [];
        const apiKey = env.STEAM_API_KEY;

        if (!steamId || !apiKey || appIds.length === 0) {
          return new Response(JSON.stringify({ results: [] }), { status: 200, headers: corsHeaders });
        }

        const results = [];
        const batchSize = 10;

        for (let i = 0; i < appIds.length; i += batchSize) {
          const batch = appIds.slice(i, i + batchSize);
          const batchResults = await Promise.all(
            batch.map(async appId => {
              try {
                const achRes = await fetch(
                  `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${appId}&key=${apiKey}&steamid=${steamId}`
                );
                if (!achRes.ok) return { app_id: appId, achievements_unlocked: 0, achievements_total: 0 };

                const achData = await achRes.json();
                const achievements = achData?.playerstats?.achievements;

                if (Array.isArray(achievements) && achievements.length > 0) {
                  return {
                    app_id: appId,
                    achievements_total: achievements.length,
                    achievements_unlocked: achievements.filter(a => a.achieved === 1).length,
                  };
                }
              } catch (_) {}
              return { app_id: appId, achievements_unlocked: 0, achievements_total: 0 };
            })
          );
          results.push(...batchResults);
        }

        return new Response(JSON.stringify({ results }), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(JSON.stringify({ error: "Chyba při stahování achievementů: " + err.message }), { status: 500, headers: corsHeaders });
      }
    }

    return env.ASSETS.fetch(request);
  }
};
