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

    // 2b. ENDPOINT: Detailní seznam achievementů pro jednu hru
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

    // 2c. ENDPOINT: Žánry ze Steam Store API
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

    // 3. ENDPOINT: AI odhad času do 100 % s Google Search groundingem (bez fallbacku na 30 h)
    if (url.pathname === "/api/estimate-platinum" && request.method === "POST") {
      try {
        const body = await request.json();
        const gameName = String(body?.gameName || "").trim();
        const customQuery = String(body?.query || "").trim();
        if (!gameName) {
          return new Response(JSON.stringify({ error: "Chybí název hry." }), { status: 400, headers: corsHeaders });
        }

        const apiKey = String(env.GEMINI_API_KEY || "").trim();
        if (!apiKey) {
          return new Response(
            JSON.stringify({
              error: "GEMINI_API_KEY není v runtime Workeru nastaven.",
              code: "MISSING_GEMINI_API_KEY",
            }),
            { status: 500, headers: corsHeaders }
          );
        }

        const searchQuery =
          customQuery ||
          `"${gameName}" howlongtobeat completionist OR trueachievements OR psnprofiles hours to 100%`;

        const prompt = [
          `Use Google Search to find the real completionist / 100% achievements / Platinum Trophy playtime for "${gameName}".`,
          `Search query: ${searchQuery}`,
          `Prioritize HowLongToBeat "Completionist", TrueAchievements, PSNProfiles, or Steam completion guides.`,
          `Ignore Main Story and Main + Extras. If only a range is reported, use its midpoint rounded to 0.5h.`,
          `If no reliable source matches, set hours to null. Never invent a default fallback number.`,
          `Return ONLY valid JSON without markdown fences: {"source":"...","range_found":"...","hours":number|null,"note":"..."}`
        ].join("\n");

        const configuredModel = String(env.GEMINI_MODEL || "").trim().replace(/^models\//, "");
        const candidateModels = [
          configuredModel,
          "gemini-3.5-flash-lite",
          "gemini-2.5-flash",
        ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

        const apiVersions = ["v1beta", "v1"];

        let geminiRes = null;
        let lastErrText = "";
        let lastStatus = 502;
        let usedModel = candidateModels[0];
        let usedVersion = "v1beta";
        const attemptedErrors = [];

        const requestPayload = {
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: {
            temperature: 0.1,
          },
        };

        outer: for (const modelName of candidateModels) {
          for (const version of apiVersions) {
            const endpoint = `https://generativelanguage.googleapis.com/${version}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const res = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(requestPayload),
            });

            if (res.ok) {
              geminiRes = res;
              usedModel = modelName;
              usedVersion = version;
              break outer;
            }

            lastStatus = res.status;
            lastErrText = await res.text();
            usedModel = modelName;
            usedVersion = version;
            attemptedErrors.push(`${modelName}/${version}: ${res.status}`);

            // U 404 zkus další model / verzi; u jiných chyb (např. 401/403/429) přestaň zkoušet
            if (res.status !== 404) {
              break outer;
            }
          }
        }

        if (!geminiRes || !geminiRes.ok) {
          return new Response(
            JSON.stringify({
              error: `Gemini API chyba (${lastStatus}) [${usedModel}/${usedVersion}] (zkoušeno: ${attemptedErrors.join(", ")}): ${lastErrText}`,
            }),
            { status: 502, headers: corsHeaders }
          );
        }

        const geminiData = await geminiRes.json();
        const rawText =
          geminiData?.candidates?.[0]?.content?.parts
            ?.map(p => p?.text || "")
            .join("")
            .trim() || "";

        let parsed = null;
        try {
          const cleaned = rawText.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
          parsed = JSON.parse(cleaned);
        } catch {
          const match = rawText.match(/\{[\s\S]*\}/);
          if (match) {
            try { parsed = JSON.parse(match[0]); } catch { parsed = null; }
          }
        }

        const rawHours = parsed?.hours;
        const numericHours = typeof rawHours === "number"
          ? rawHours
          : Number(String(rawHours ?? "").replace(",", "."));
        const hours = Number.isFinite(numericHours) && numericHours > 0
          ? Math.min(2000, Math.round(numericHours * 10) / 10)
          : null;

        const groundingChunks = geminiData?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const groundingSources = groundingChunks
          .map(c => c?.web?.uri || c?.web?.title)
          .filter(Boolean)
          .slice(0, 5);

        return new Response(
          JSON.stringify({
            gameName,
            model: usedModel,
            apiVersion: usedVersion,
            source: typeof parsed?.source === "string" ? parsed.source : "ai",
            range_found: typeof parsed?.range_found === "string" ? parsed.range_found : "",
            hours,
            note: typeof parsed?.note === "string" ? parsed.note : "",
            groundingSources,
            rawPreview: hours === null ? rawText.slice(0, 400) : undefined
          }),
          { status: 200, headers: corsHeaders }
        );
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
      }
    }

    return env.ASSETS.fetch(request);
  }
};
