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
                if (!achRes.ok) {
                  return { app_id: appId, achievements_unlocked: 0, achievements_total: 0, last_achievement_at: null };
                }

                const achData = await achRes.json();
                const achievements = achData?.playerstats?.achievements;

                if (Array.isArray(achievements) && achievements.length > 0) {
                  const unlockedList = achievements.filter(a => a.achieved === 1);
                  const maxUnlockTime = unlockedList.reduce((max, a) => {
                    const ts = Number(a.unlocktime || 0);
                    return ts > max ? ts : max;
                  }, 0);

                  return {
                    app_id: appId,
                    achievements_total: achievements.length,
                    achievements_unlocked: unlockedList.length,
                    last_achievement_at: maxUnlockTime > 0 ? new Date(maxUnlockTime * 1000).toISOString() : null,
                  };
                }
              } catch (_) {}
              return { app_id: appId, achievements_unlocked: 0, achievements_total: 0, last_achievement_at: null };
            })
          );
          results.push(...batchResults);
        }

        return new Response(JSON.stringify({ results }), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(JSON.stringify({ error: "Chyba při stahování achievementů: " + err.message }), { status: 500, headers: corsHeaders });
      }
    }

    // 2b. ENDPOINT: Detailní seznam achievementů pro jednu hru (splněné nahoře, pak nesplněné)
    if (url.pathname === "/api/steam-game-achievements" && request.method === "POST") {
      try {
        const body = await request.json();
        const steamId = String(body.steamId || "").trim();
        const appId = Number(body.appId);
        const apiKey = env.STEAM_API_KEY;

        if (!steamId || !Number.isFinite(appId) || appId <= 0) {
          return new Response(JSON.stringify({ error: "Chybí steamId nebo appId." }), { status: 400, headers: corsHeaders });
        }
        if (!apiKey) {
          return new Response(JSON.stringify({ error: "Chybí STEAM_API_KEY v nastavení Cloudflare." }), { status: 500, headers: corsHeaders });
        }

        const [playerRes, schemaRes] = await Promise.all([
          fetch(`https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${appId}&key=${apiKey}&steamid=${steamId}&l=czech`),
          fetch(`https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?appid=${appId}&key=${apiKey}&l=czech`)
        ]);

        const playerJson = playerRes.ok ? await playerRes.json() : null;
        const schemaJson = schemaRes.ok ? await schemaRes.json() : null;

        const playerAch = Array.isArray(playerJson?.playerstats?.achievements)
          ? playerJson.playerstats.achievements
          : [];
        const schemaAch = Array.isArray(schemaJson?.game?.availableGameStats?.achievements)
          ? schemaJson.game.availableGameStats.achievements
          : [];

        const schemaMap = new Map(schemaAch.map(item => [item.name, item]));
        const playerMap = new Map(playerAch.map(item => [item.apiname, item]));
        const allKeys = new Set([...schemaMap.keys(), ...playerMap.keys()]);

        const merged = [];
        for (const apiName of allKeys) {
          const s = schemaMap.get(apiName) || {};
          const p = playerMap.get(apiName) || {};
          const unlocked = p.achieved === 1;
          const unlockTime = Number(p.unlocktime || 0);

          merged.push({
            api_name: apiName,
            name: p.name || s.displayName || apiName,
            description: p.description || s.description || "",
            hidden: Number(s.hidden || 0) === 1,
            icon: unlocked ? (s.icon || s.icongray || "") : (s.icongray || s.icon || ""),
            unlocked,
            unlock_time: unlockTime,
            unlocked_at: unlockTime > 0 ? new Date(unlockTime * 1000).toISOString() : null,
          });
        }

        merged.sort((a, b) => {
          if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
          if (a.unlocked && b.unlocked) return b.unlock_time - a.unlock_time;
          return a.name.localeCompare(b.name, "cs");
        });

        const unlockedCount = merged.filter(a => a.unlocked).length;
        const maxTs = merged.reduce((m, a) => (a.unlock_time > m ? a.unlock_time : m), 0);

        return new Response(
          JSON.stringify({
            app_id: appId,
            game_name: schemaJson?.game?.gameName || playerJson?.playerstats?.gameName || "",
            achievements_total: merged.length,
            achievements_unlocked: unlockedCount,
            last_achievement_at: maxTs > 0 ? new Date(maxTs * 1000).toISOString() : null,
            achievements: merged,
          }),
          { status: 200, headers: corsHeaders }
        );
      } catch (err) {
        return new Response(JSON.stringify({ error: "Chyba při načítání detailu achievementů: " + err.message }), { status: 500, headers: corsHeaders });
      }
    }

    // 2c. ENDPOINT: Žánry ze Steam Store API (pro pavučinový graf v Replay)
    if (url.pathname === "/api/steam-genres" && request.method === "POST") {
      try {
        const body = await request.json();
        const appIds = Array.isArray(body.appIds) ? body.appIds.slice(0, 20) : [];
        const results = [];

        for (const rawId of appIds) {
          const appId = Number(rawId);
          if (!Number.isFinite(appId) || appId <= 0) continue;

          try {
            const res = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appId}&l=english`);
            if (!res.ok) {
              results.push({ app_id: appId, genres: [] });
              continue;
            }
            const json = await res.json();
            const entry = json?.[String(appId)];
            const genres = entry?.success && Array.isArray(entry?.data?.genres)
              ? entry.data.genres.map(g => g.description).filter(Boolean)
              : [];
            results.push({ app_id: appId, genres });
          } catch (_) {
            results.push({ app_id: appId, genres: [] });
          }
        }

        return new Response(JSON.stringify({ results }), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(JSON.stringify({ error: "Chyba při stahování žánrů: " + err.message }), { status: 500, headers: corsHeaders });
      }
    }

    // 3. ENDPOINT: AI odhad času do 100 % podle názvu a typu/žánru hry
    if (url.pathname === "/api/estimate-platinum" && request.method === "POST") {
      try {
        const body = await request.json();
        const gameName = (body?.gameName || "").trim();
        if (!gameName) {
          return new Response(JSON.stringify({ error: "Chybí název hry." }), { status: 400, headers: corsHeaders });
        }

        const estimateByGenreFallback = (name) => {
          const n = name.toLowerCase();
          if (/(rpg|witcher|elden|skyrim|persona|final fantasy|baldur|cyberpunk|monster hunter)/.test(n)) return 95;
          if (/(lego|adventure|life is strange|telltale|portal|firewatch|journey|stray)/.test(n)) return 18;
          if (/(souls|bloodborne|sekiro|hollow knight|celeste|dead cells|hades)/.test(n)) return 55;
          if (/(call of duty|battlefield|halo|doom|resident evil|metro|tomb raider)/.test(n)) return 26;
          if (/(civilization|total war|hoi4|eu4|stellaris|rimworld|factorio)/.test(n)) return 140;
          return 30;
        };

        const apiKey = env.GEMINI_API_KEY;
        if (!apiKey) {
          return new Response(
            JSON.stringify({
              hours: estimateByGenreFallback(gameName),
              source: "fallback",
              warning: "GEMINI_API_KEY nebyl v runtime nalezen, použit záložní odhad."
            }),
            { status: 200, headers: corsHeaders }
          );
        }

        const prompt = [
          `Odhadni průměrný počet hodin potřebných k získání 100 % achievementů / platiny ve hře "${gameName}".`,
          `Pokud neznáš přesné statistiky, proveď kvalifikovaný odhad podle typu a žánru hry (např. krátká indie/logická hra ~4-12 h, lineární příběhová akce ~15-30 h, RPG/open-world/soulslike ~50-120 h, rozsáhlé grind/MMO/strategie ~150+ h).`,
          `Nikdy neodpovídej "nevím" ani rozsahem. Vrať POUZE jedno kladné celé číslo (např. 24).`
        ].join(" ");

        const geminiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.2,
                maxOutputTokens: 32,
                thinkingConfig: { thinkingBudget: 0 }
              }
            })
          }
        );

        if (!geminiRes.ok) {
          return new Response(
            JSON.stringify({
              hours: estimateByGenreFallback(gameName),
              source: "fallback",
              warning: "Gemini API vrátilo chybu, použit záložní odhad."
            }),
            { status: 200, headers: corsHeaders }
          );
        }

        const geminiData = await geminiRes.json();
        const rawText = (geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
        const match = rawText.match(/\d+/);
        const parsedHours = match ? Number(match[0]) : NaN;
        const hours = Number.isFinite(parsedHours) && parsedHours > 0
          ? Math.min(2000, Math.round(parsedHours))
          : estimateByGenreFallback(gameName);

        return new Response(JSON.stringify({ hours, source: "ai" }), { status: 200, headers: corsHeaders });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
      }
    }

    return env.ASSETS.fetch(request);
  }
};
