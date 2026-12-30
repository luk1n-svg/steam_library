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
        const steamId = String(body.steamId || "").trim();
        const appIds = Array.isArray(body.appIds)
          ? [...new Set(body.appIds.map(Number).filter(id => Number.isFinite(id) && id > 0))].slice(0, 40)
          : [];
        const includeDetails = body.includeDetails === true || (body.includeDetails !== false && appIds.length === 1);
        const apiKey = env.STEAM_API_KEY;

        if (!steamId || !apiKey || appIds.length === 0) {
          return new Response(JSON.stringify({ results: [] }), { status: 200, headers: corsHeaders });
        }

        const results = [];
        const batchSize = includeDetails ? 4 : 10;

        for (let i = 0; i < appIds.length; i += batchSize) {
          const batch = appIds.slice(i, i + batchSize);
          const batchResults = await Promise.all(
            batch.map(async appId => {
              try {
                const playerPromise = fetch(
                  `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${appId}&key=${apiKey}&steamid=${steamId}&l=czech`
                );
                const schemaPromise = includeDetails
                  ? fetch(`https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?appid=${appId}&key=${apiKey}&l=czech`)
                  : Promise.resolve(null);

                const [achRes, schemaRes] = await Promise.all([playerPromise, schemaPromise]);
                if (!achRes.ok) {
                  return {
                    app_id: appId,
                    achievements_unlocked: 0,
                    achievements_total: 0,
                    last_achievement_at: null,
                    ...(includeDetails ? { achievements: [] } : {})
                  };
                }

                const achData = await achRes.json();
                const playerAch = Array.isArray(achData?.playerstats?.achievements)
                  ? achData.playerstats.achievements
                  : [];

                if (!includeDetails) {
                  if (playerAch.length > 0) {
                    const unlockedList = playerAch.filter(a => Number(a.achieved) === 1);
                    const maxUnlockTime = unlockedList.reduce((max, a) => {
                      const ts = Number(a.unlocktime || 0);
                      return ts > max ? ts : max;
                    }, 0);

                    return {
                      app_id: appId,
                      achievements_total: playerAch.length,
                      achievements_unlocked: unlockedList.length,
                      last_achievement_at: maxUnlockTime > 0 ? new Date(maxUnlockTime * 1000).toISOString() : null,
                    };
                  }
                  return { app_id: appId, achievements_unlocked: 0, achievements_total: 0, last_achievement_at: null };
                }

                const schemaJson = schemaRes && schemaRes.ok ? await schemaRes.json().catch(() => null) : null;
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
                  const unlocked = Number(p.achieved) === 1;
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

                return {
                  app_id: appId,
                  game_name: schemaJson?.game?.gameName || achData?.playerstats?.gameName || "",
                  achievements_total: merged.length,
                  achievements_unlocked: unlockedCount,
                  last_achievement_at: maxTs > 0 ? new Date(maxTs * 1000).toISOString() : null,
                  achievements: merged,
                };
              } catch (_) {}

              return {
                app_id: appId,
                achievements_unlocked: 0,
                achievements_total: 0,
                last_achievement_at: null,
                ...(includeDetails ? { achievements: [] } : {})
              };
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

    // 3. ENDPOINT: Živé vyhledávání (Tavily) + Cloudflare Workers AI (zdarma)
    if (url.pathname === "/api/estimate-platinum" && request.method === "POST") {
      try {
        const body = await request.json();
        const gameName = String(body?.gameName || "").trim();
        const customQuery = String(body?.query || "").trim();
        if (!gameName) {
          return new Response(JSON.stringify({ error: "Chybí název hry." }), { status: 400, headers: corsHeaders });
        }

        const tavilyKey = String(env.TAVILY_API_KEY || "").trim();
        if (!tavilyKey) {
          return new Response(
            JSON.stringify({ error: "Chybí TAVILY_API_KEY v nastavení Cloudflare." }),
            { status: 500, headers: corsHeaders }
          );
        }

        if (!env.AI) {
          return new Response(
            JSON.stringify({ error: "Chybí binding AI ve wrangler.jsonc." }),
            { status: 500, headers: corsHeaders }
          );
        }

        const searchQuery =
          customQuery ||
          `"${gameName}" howlongtobeat completionist OR trueachievements OR psnprofiles hours to 100%`;

        // 1. Krok: Stažení reálných výsledků z Tavily
        const tavilyRes = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: tavilyKey,
            query: searchQuery,
            search_depth: "basic",
            max_results: 5,
            include_answer: false
          }),
        });

        if (!tavilyRes.ok) {
          const errText = await tavilyRes.text();
          return new Response(
            JSON.stringify({ error: `Tavily API chyba (${tavilyRes.status}): ${errText}` }),
            { status: 502, headers: corsHeaders }
          );
        }

        const tavilyData = await tavilyRes.json();
        const results = Array.isArray(tavilyData?.results) ? tavilyData.results : [];

        const contextText = results
          .map((r, i) => `[${i + 1}] Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
          .join("\n\n");

        const groundingSources = results
          .map(r => r.url)
          .filter(Boolean)
          .slice(0, 5);

        // 2. Krok: Extrakce času přes bezplatné Cloudflare Workers AI s fallbackem na aktuální modely
        const systemPrompt = [
          `You are a precise data extraction assistant.`,
          `From the provided web search snippets, extract the real completionist / 100% achievements / Platinum Trophy playtime in hours for the game "${gameName}".`,
          `Prioritize HowLongToBeat "Completionist", TrueAchievements, PSNProfiles, or Steam completion guides.`,
          `Ignore "Main Story" and "Main + Extras". If only a range is reported (e.g. "40-50 hours"), use its midpoint rounded to 0.5h (e.g. 45).`,
          `If no reliable completionist/100% number is present in the snippets, set hours to null. Never invent a default fallback number.`,
          `Respond with ONLY valid JSON without markdown code fences or extra text:`,
          `{"source":"...","range_found":"...","hours":number|null,"note":"..."}`
        ].join("\n");

        const candidateModels = [
          String(env.WORKERS_AI_MODEL || "").trim(),
          "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          "@cf/meta/llama-3.1-8b-instruct-fast",
          "@cf/mistral/mistral-small-3.1-24b-instruct",
          "@cf/google/gemma-3-12b-it",
        ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

        let aiResponse = null;
        let usedModel = candidateModels[0];
        const attemptedErrors = [];

        const aiMessages = [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Game: ${gameName}\n\nSearch snippets:\n${contextText}` }
        ];

        for (const modelName of candidateModels) {
          try {
            try {
              aiResponse = await env.AI.run(modelName, {
                messages: aiMessages,
                temperature: 0.1,
                response_format: { type: "json_object" },
              });
            } catch (_) {
              aiResponse = await env.AI.run(modelName, {
                messages: aiMessages,
                temperature: 0.1,
              });
            }
            usedModel = modelName;
            break;
          } catch (err) {
            const msg = String(err?.message || err || "Unknown AI error");
            attemptedErrors.push(`${modelName}: ${msg}`);
            const isDeprecatedOrMissing = /5028|deprecated|404|not found|410|no longer available/i.test(msg);
            if (!isDeprecatedOrMissing && modelName !== candidateModels[candidateModels.length - 1]) {
              continue;
            }
          }
        }

        if (!aiResponse) {
          return new Response(
            JSON.stringify({
              error: `Workers AI chyba (zkoušeno: ${attemptedErrors.join(" | ")})`,
            }),
            { status: 502, headers: corsHeaders }
          );
        }

        const rawCandidate =
          aiResponse?.response ??
          aiResponse?.result?.response ??
          aiResponse?.output_text ??
          aiResponse?.choices?.[0]?.message?.content ??
          aiResponse;

        let parsed = null;
        let rawText = "";

        if (typeof rawCandidate === "object" && rawCandidate !== null) {
          rawText = JSON.stringify(rawCandidate);
          if ("hours" in rawCandidate || "source" in rawCandidate || "range_found" in rawCandidate) {
            parsed = rawCandidate;
          }
        } else {
          rawText = String(rawCandidate ?? "").trim();
        }

        if (!parsed && rawText) {
          try {
            const cleaned = rawText.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
            parsed = JSON.parse(cleaned);
          } catch {
            const match = rawText.match(/\{[\s\S]*\}/);
            if (match) {
              try { parsed = JSON.parse(match[0]); } catch { parsed = null; }
            }
          }
        }

        const rawHours = parsed?.hours;
        const numericHours = typeof rawHours === "number"
          ? rawHours
          : Number(String(rawHours ?? "").replace(",", "."));
        const hours = Number.isFinite(numericHours) && numericHours > 0
          ? Math.min(2000, Math.round(numericHours * 10) / 10)
          : null;

        return new Response(
          JSON.stringify({
            gameName,
            model: usedModel,
            source: typeof parsed?.source === "string" ? parsed.source : "tavily+workers-ai",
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