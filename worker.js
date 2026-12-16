export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/steam-library" && request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        },
      });
    }

    if (url.pathname === "/api/steam-library" && request.method === "POST") {
      const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json",
      };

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
            achievements_unlocked: 0,
            achievements_total: 0,
          }))
          .sort((a, b) => b.playtime_hours - a.playtime_hours);

        // Stažení achievementů pro až 40 nejhranějších her v dávkách po 10
        const playedGames = games.filter(g => g.playtime_hours > 0).slice(0, 40);
        const batchSize = 10;

        for (let i = 0; i < playedGames.length; i += batchSize) {
          const batch = playedGames.slice(i, i + batchSize);
          await Promise.all(
            batch.map(async game => {
              try {
                const achRes = await fetch(
                  `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${game.app_id}&key=${apiKey}&steamid=${steamId64}`
                );
                if (!achRes.ok) return;

                const achData = await achRes.json();
                const achievements = achData?.playerstats?.achievements;

                if (Array.isArray(achievements) && achievements.length > 0) {
                  game.achievements_total = achievements.length;
                  game.achievements_unlocked = achievements.filter(a => a.achieved === 1).length;
                }
              } catch (_) {
                // Hra nemá achievementy -> zůstane 0 / 0
              }
            })
          );
        }

        return new Response(JSON.stringify({ steamId: steamId64, totalCount: games.length, games }), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(JSON.stringify({ error: "Chyba Steam API: " + err.message }), { status: 500, headers: corsHeaders });
      }
    }

    return env.ASSETS.fetch(request);
  }
};
