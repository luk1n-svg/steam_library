const STEAM_TIMEOUT_MS = 8000;
const TAVILY_TIMEOUT_MS = 12000;

async function fetchWithTimeout(url, options = {}, timeoutMs = STEAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = STEAM_TIMEOUT_MS) {
  const res = await fetchWithTimeout(url, {}, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

function extractSteamId64(profile) {
  const candidates = [profile?.steam_id, profile?.steamid, profile?.steam_url, profile?.steam_profile_url];
  for (const raw of candidates) {
    if (!raw) continue;
    const match = String(raw).match(/\b(7656119\d{10})\b/);
    if (match) return match[1];
  }
  return "";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Content-Type": "application/json",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    if (url.pathname === "/api/steam-library" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const profileInput = String(body?.profileUrl || "").trim();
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
          const data = await fetchJsonWithTimeout(
            `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v0001/?key=${encodeURIComponent(apiKey)}&vanityurl=${encodeURIComponent(vanityName)}`
          );
          if (data?.response?.success === 1) steamId64 = String(data.response.steamid);
          else return new Response(JSON.stringify({ error: `Profil "${vanityName}" nebyl nalezen.` }), { status: 404, headers: corsHeaders });
        }

        const gamesData = await fetchJsonWithTimeout(
          `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1&format=json`
        );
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

    if (url.pathname === "/api/steam-achievements" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const steamId = String(body?.steamId || "").trim();
        const appIds = Array.isArray(body?.appIds)
          ? [...new Set(body.appIds.map(Number).filter(id => Number.isInteger(id) && id > 0))].slice(0, 40)
          : [];
        const includeDetails = body?.includeDetails === true || (body?.includeDetails !== false && appIds.length === 1);
        const apiKey = env.STEAM_API_KEY;

        if (!/^\d{17}$/.test(steamId) || !apiKey || appIds.length === 0) {
          return new Response(JSON.stringify({ results: [] }), { status: 200, headers: corsHeaders });
        }

        const results = [];
        const batchSize = includeDetails ? 4 : 10;

        for (let i = 0; i < appIds.length; i += batchSize) {
          const batch = appIds.slice(i, i + batchSize);
          const batchResults = await Promise.all(
            batch.map(async appId => {
              try {
                const playerPromise = fetchWithTimeout(
                  `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${appId}&key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId)}&l=czech`
                );
                const schemaPromise = includeDetails
                  ? fetchWithTimeout(`https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?appid=${appId}&key=${encodeURIComponent(apiKey)}&l=czech`)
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

    if (url.pathname === "/api/steam-game-achievements" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const steamId = String(body?.steamId || "").trim();
        const appId = Number(body?.appId);
        const apiKey = env.STEAM_API_KEY;

        if (!/^\d{17}$/.test(steamId) || !Number.isInteger(appId) || appId <= 0) {
          return new Response(JSON.stringify({ error: "Chybí platné steamId nebo appId." }), { status: 400, headers: corsHeaders });
        }
        if (!apiKey) {
          return new Response(JSON.stringify({ error: "Chybí STEAM_API_KEY v nastavení Cloudflare." }), { status: 500, headers: corsHeaders });
        }

        const [playerRes, schemaRes] = await Promise.all([
          fetchWithTimeout(`https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${appId}&key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId)}&l=czech`),
          fetchWithTimeout(`https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?appid=${appId}&key=${encodeURIComponent(apiKey)}&l=czech`)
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

    if (url.pathname === "/api/steam-genres" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const appIds = Array.isArray(body?.appIds) ? body.appIds.slice(0, 20) : [];
        const results = [];

        for (const rawId of appIds) {
          const appId = Number(rawId);
          if (!Number.isInteger(appId) || appId <= 0) continue;

          try {
            const res = await fetchWithTimeout(`https://store.steampowered.com/api/appdetails?appids=${appId}&l=english`);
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

    if (url.pathname === "/api/estimate-platinum" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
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

        const tavilyRes = await fetchWithTimeout(
          "https://api.tavily.com/search",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              api_key: tavilyKey,
              query: searchQuery,
              search_depth: "basic",
              max_results: 3,
              include_answer: false
            }),
          },
          TAVILY_TIMEOUT_MS
        );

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
          .map((r, i) => `[${i + 1}] ${r.title} | ${r.url}\n${String(r.content || "").slice(0, 450)}`)
          .join("\n\n");

        const groundingSources = results
          .map(r => r.url)
          .filter(Boolean)
          .slice(0, 3);

        const systemPrompt = [
          `Extract completionist / 100% achievements / Platinum hours for "${gameName}" from snippets.`,
          `Prefer HowLongToBeat Completionist, TrueAchievements, PSNProfiles. Ignore Main Story.`,
          `If only a range is given, use its midpoint rounded to 0.5h. If unknown, use null.`,
          `Reply ONLY with JSON: {"source":"...","range_found":"...","hours":number|null,"note":"..."}`
        ].join("\n");

        const candidateModels = [
          String(env.WORKERS_AI_MODEL || "").trim(),
          "@cf/meta/llama-3.1-8b-instruct-fast",
          "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

        let aiResponse = null;
        let usedModel = candidateModels[0];
        const attemptedErrors = [];

        const aiMessages = [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Game: ${gameName}\n\n${contextText}` }
        ];

        for (const modelName of candidateModels) {
          try {
            try {
              aiResponse = await env.AI.run(modelName, {
                messages: aiMessages,
                temperature: 0.1,
                max_tokens: 220,
                response_format: { type: "json_object" },
              });
            } catch (_) {
              aiResponse = await env.AI.run(modelName, {
                messages: aiMessages,
                temperature: 0.1,
                max_tokens: 220,
              });
            }
            usedModel = modelName;
            break;
          } catch (err) {
            const msg = String(err?.message || err || "Unknown AI error");
            attemptedErrors.push(`${modelName}: ${msg}`);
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

    if (url.pathname === "/api/sync-friend-library" && request.method === "POST") {
      try {
        const authHeader = request.headers.get("Authorization") || "";
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        if (!token) {
          return new Response(JSON.stringify({ error: "Chybí autorizační token." }), { status: 401, headers: corsHeaders });
        }

        const supabaseUrl = env?.SUPABASE_URL;
        const serviceKey = env?.SUPABASE_SERVICE_ROLE_KEY;
        const steamKey = env?.STEAM_API_KEY;

        if (!supabaseUrl || !serviceKey || !steamKey) {
          return new Response(
            JSON.stringify({ error: "Chybí SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY nebo STEAM_API_KEY." }),
            { status: 500, headers: corsHeaders }
          );
        }

        const sbHeaders = {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json"
        };

        const userRes = await fetchWithTimeout(`${supabaseUrl}/auth/v1/user`, {
          headers: { apikey: serviceKey, Authorization: `Bearer ${token}` }
        });
        if (!userRes.ok) {
          return new Response(JSON.stringify({ error: "Neplatná session." }), { status: 401, headers: corsHeaders });
        }
        const caller = await userRes.json();
        const callerId = caller?.id;

        const body = await request.json().catch(() => ({}));
        const targetUserId = String(body?.targetUserId || "").trim();
        const requestedAppIds = Array.isArray(body?.appIds)
          ? [...new Set(body.appIds.map(Number).filter(id => Number.isInteger(id) && id > 0))]
          : [];

        if (!targetUserId) {
          return new Response(JSON.stringify({ error: "Chybí targetUserId." }), { status: 400, headers: corsHeaders });
        }

        if (targetUserId !== callerId) {
          const [myPartiesRes, theirPartiesRes] = await Promise.all([
            fetchWithTimeout(`${supabaseUrl}/rest/v1/party_members?user_id=eq.${encodeURIComponent(callerId)}&select=party_id`, { headers: sbHeaders }),
            fetchWithTimeout(`${supabaseUrl}/rest/v1/party_members?user_id=eq.${encodeURIComponent(targetUserId)}&select=party_id`, { headers: sbHeaders })
          ]);
          if (!myPartiesRes.ok || !theirPartiesRes.ok) {
            return new Response(JSON.stringify({ error: "Nepodařilo se ověřit členství v partě." }), { status: 502, headers: corsHeaders });
          }
          const myPartiesData = await myPartiesRes.json().catch(() => null);
          const theirPartiesData = await theirPartiesRes.json().catch(() => null);
          if (!Array.isArray(myPartiesData) || !Array.isArray(theirPartiesData)) {
            return new Response(JSON.stringify({ error: "Neplatná odpověď při ověření party." }), { status: 502, headers: corsHeaders });
          }
          const myParties = new Set(myPartiesData.map(r => r.party_id));
          const sharesParty = theirPartiesData.some(r => myParties.has(r.party_id));
          if (!sharesParty) {
            return new Response(JSON.stringify({ error: "Nejste ve stejné partě." }), { status: 403, headers: corsHeaders });
          }
        }

        const profRes = await fetchWithTimeout(
          `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(targetUserId)}&select=*&limit=1`,
          { headers: sbHeaders }
        );
        if (!profRes.ok) {
          return new Response(JSON.stringify({ error: "Nepodařilo se načíst profil hráče." }), { status: 502, headers: corsHeaders });
        }
        const profiles = await profRes.json().catch(() => null);
        const profile = Array.isArray(profiles) ? profiles[0] : null;
        const steamId64 = extractSteamId64(profile);

        if (!steamId64) {
          return new Response(JSON.stringify({ error: "Hráč nemá uložené SteamID64." }), { status: 400, headers: corsHeaders });
        }

        const existingMap = new Map();
        const pageSize = 1000;
        for (let from = 0; ; from += pageSize) {
          const exRes = await fetchWithTimeout(
            `${supabaseUrl}/rest/v1/user_games?user_id=eq.${encodeURIComponent(targetUserId)}&select=app_id,achievements_unlocked,achievements_total,last_achievement_at`,
            { headers: { ...sbHeaders, Range: `${from}-${from + pageSize - 1}` } }
          );
          if (!exRes.ok) break;
          const exRows = await exRes.json().catch(() => []);
          if (!Array.isArray(exRows) || exRows.length === 0) break;
          for (const row of exRows) existingMap.set(Number(row.app_id), row);
          if (exRows.length < pageSize) break;
        }

        const gamesData = await fetchJsonWithTimeout(
          `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${encodeURIComponent(steamKey)}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1&format=json`
        );
        const rawGames = Array.isArray(gamesData?.response?.games) ? gamesData.response.games : [];

        if (rawGames.length === 0) {
          return new Response(JSON.stringify({ error: "Knihovna hráče je prázdná nebo soukromá." }), { status: 403, headers: corsHeaders });
        }

        const formattedGames = rawGames
          .map(g => {
            const appId = Number(g.appid);
            const existing = existingMap.get(appId);
            return {
              user_id: targetUserId,
              app_id: appId,
              name: g.name || `App ${g.appid}`,
              playtime_hours: Math.round((Number(g.playtime_forever || 0) / 60) * 10) / 10,
              achievements_unlocked: Number(existing?.achievements_unlocked || 0),
              achievements_total: Number(existing?.achievements_total || 0),
              last_achievement_at: existing?.last_achievement_at || null
            };
          })
          .sort((a, b) => b.playtime_hours - a.playtime_hours);

        const targetApps = requestedAppIds.length > 0
          ? formattedGames.filter(g => requestedAppIds.includes(g.app_id)).slice(0, 35)
          : formattedGames.filter(g => g.playtime_hours > 0).slice(0, 35);

        let achievementsUpdated = 0;
        for (let i = 0; i < targetApps.length; i += 10) {
          const batch = targetApps.slice(i, i + 10);
          await Promise.all(
            batch.map(async game => {
              try {
                const achData = await fetchJsonWithTimeout(
                  `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid=${game.app_id}&key=${encodeURIComponent(steamKey)}&steamid=${encodeURIComponent(steamId64)}`,
                  5000
                );
                const achievements = achData?.playerstats?.achievements;
                if (Array.isArray(achievements) && achievements.length > 0) {
                  let unlocked = 0;
                  let maxTs = 0;
                  for (const ach of achievements) {
                    if (Number(ach?.achieved) === 1 || ach?.achieved === true) {
                      unlocked++;
                      const ts = Number(ach?.unlocktime || 0);
                      if (ts > maxTs) maxTs = ts;
                    }
                  }
                  game.achievements_total = achievements.length;
                  game.achievements_unlocked = unlocked;
                  game.last_achievement_at = maxTs > 0 ? new Date(maxTs * 1000).toISOString() : null;
                  achievementsUpdated++;
                }
              } catch {
                // Ignorovat hry bez veřejných achievementů
              }
            })
          );
        }

        const rowsToSync = requestedAppIds.length > 0 ? targetApps : formattedGames;
        for (let i = 0; i < rowsToSync.length; i += 200) {
          const chunk = rowsToSync.slice(i, i + 200);
          const upRes = await fetchWithTimeout(`${supabaseUrl}/rest/v1/user_games?on_conflict=user_id,app_id`, {
            method: "POST",
            headers: { ...sbHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
            body: JSON.stringify(chunk)
          });
          if (!upRes.ok) {
            const errText = await upRes.text();
            throw new Error(`Supabase upsert selhal: ${errText}`);
          }
        }

        return new Response(
          JSON.stringify({ ok: true, gamesUpdated: rowsToSync.length, achievementsUpdated }),
          { status: 200, headers: corsHeaders }
        );
      } catch (err) {
        return new Response(
          JSON.stringify({ error: err?.message || "Chyba synchronizace knihovny." }),
          { status: 500, headers: corsHeaders }
        );
      }
    }

    return env.ASSETS.fetch(request);
  }
};
