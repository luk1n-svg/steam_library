const STEAM_TIMEOUT_MS = 8000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json; charset=utf-8'
};

async function fetchJsonWithTimeout(url, timeoutMs = STEAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function extractSteamId64(profile) {
  const candidates = [profile?.steam_id, profile?.steamid, profile?.steam_url, profile?.steam_profile_url];
  for (const raw of candidates) {
    if (!raw) continue;
    const match = String(raw).match(/\b(7656119\d{10})\b/);
    if (match) return match[1];
  }
  return '';
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return new Response(JSON.stringify({ error: 'Chybí autorizační token.' }), { status: 401, headers: CORS_HEADERS });
    }

    const supabaseUrl = env?.SUPABASE_URL;
    const serviceKey = env?.SUPABASE_SERVICE_ROLE_KEY;
    const steamKey = env?.STEAM_API_KEY;

    if (!supabaseUrl || !serviceKey || !steamKey) {
      return new Response(
        JSON.stringify({ error: 'Chybí SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY nebo STEAM_API_KEY.' }),
        { status: 500, headers: CORS_HEADERS }
      );
    }

    const sbHeaders = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json'
    };

    // 1. Ověření přihlášeného uživatele
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${token}` }
    });
    if (!userRes.ok) {
      return new Response(JSON.stringify({ error: 'Neplatná session.' }), { status: 401, headers: CORS_HEADERS });
    }
    const caller = await userRes.json();
    const callerId = caller?.id;

    const body = await request.json().catch(() => ({}));
    const targetUserId = String(body?.targetUserId || '').trim();
    const requestedAppIds = Array.isArray(body?.appIds)
      ? [...new Set(body.appIds.map(Number).filter(id => Number.isInteger(id) && id > 0))]
      : [];

    if (!targetUserId) {
      return new Response(JSON.stringify({ error: 'Chybí targetUserId.' }), { status: 400, headers: CORS_HEADERS });
    }

    // 2. Kontrola společné party (pokud nejde o sebe sama)
    if (targetUserId !== callerId) {
      const [myPartiesRes, theirPartiesRes] = await Promise.all([
        fetch(`${supabaseUrl}/rest/v1/party_members?user_id=eq.${encodeURIComponent(callerId)}&select=party_id`, { headers: sbHeaders }),
        fetch(`${supabaseUrl}/rest/v1/party_members?user_id=eq.${encodeURIComponent(targetUserId)}&select=party_id`, { headers: sbHeaders })
      ]);
      if (!myPartiesRes.ok || !theirPartiesRes.ok) {
        return new Response(JSON.stringify({ error: 'Nepodařilo se ověřit členství v partě.' }), { status: 502, headers: CORS_HEADERS });
      }
      const myPartiesData = await myPartiesRes.json().catch(() => null);
      const theirPartiesData = await theirPartiesRes.json().catch(() => null);
      if (!Array.isArray(myPartiesData) || !Array.isArray(theirPartiesData)) {
        return new Response(JSON.stringify({ error: 'Neplatná odpověď při ověření party.' }), { status: 502, headers: CORS_HEADERS });
      }
      const myParties = new Set(myPartiesData.map(r => r.party_id));
      const sharesParty = theirPartiesData.some(r => myParties.has(r.party_id));

      if (!sharesParty) {
        return new Response(JSON.stringify({ error: 'Nejste ve stejné partě.' }), { status: 403, headers: CORS_HEADERS });
      }
    }

    // 3. Načtení profilu cílového hráče
    const profRes = await fetch(
      `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(targetUserId)}&select=*&limit=1`,
      { headers: sbHeaders }
    );
    if (!profRes.ok) {
      return new Response(JSON.stringify({ error: 'Nepodařilo se načíst profil hráče.' }), { status: 502, headers: CORS_HEADERS });
    }
    const profiles = await profRes.json().catch(() => null);
    const profile = Array.isArray(profiles) ? profiles[0] : null;
    const steamId64 = extractSteamId64(profile);

    if (!steamId64) {
      return new Response(JSON.stringify({ error: 'Hráč nemá uložené SteamID64.' }), { status: 400, headers: CORS_HEADERS });
    }

    // 4. Načtení existujících achievementů, aby se nepřepsaly na 0 / 0
    const existingMap = new Map();
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const exRes = await fetch(
        `${supabaseUrl}/rest/v1/user_games?user_id=eq.${encodeURIComponent(targetUserId)}&select=app_id,achievements_unlocked,achievements_total,last_achievement_at`,
        {
          headers: {
            ...sbHeaders,
            Range: `${from}-${from + pageSize - 1}`
          }
        }
      );
      if (!exRes.ok) break;
      const exRows = await exRes.json().catch(() => []);
      if (!Array.isArray(exRows) || exRows.length === 0) break;
      for (const row of exRows) {
        existingMap.set(Number(row.app_id), row);
      }
      if (exRows.length < pageSize) break;
    }

    // 5. Knihovna ze Steam API
    const gamesUrl =
      `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/` +
      `?key=${encodeURIComponent(steamKey)}&steamid=${encodeURIComponent(steamId64)}` +
      `&include_appinfo=1&include_played_free_games=1&format=json`;
    const gamesData = await fetchJsonWithTimeout(gamesUrl);
    const rawGames = Array.isArray(gamesData?.response?.games) ? gamesData.response.games : [];

    if (rawGames.length === 0) {
      return new Response(JSON.stringify({ error: 'Knihovna hráče je prázdná nebo soukromá.' }), { status: 403, headers: CORS_HEADERS });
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
            const achUrl =
              `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/` +
              `?appid=${game.app_id}&key=${encodeURIComponent(steamKey)}&steamid=${encodeURIComponent(steamId64)}`;
            const achData = await fetchJsonWithTimeout(achUrl, 5000);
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

    // 6. Upsert do user_games po dávkách
    const rowsToSync = requestedAppIds.length > 0 ? targetApps : formattedGames;
    for (let i = 0; i < rowsToSync.length; i += 200) {
      const chunk = rowsToSync.slice(i, i + 200);
      const upRes = await fetch(`${supabaseUrl}/rest/v1/user_games?on_conflict=user_id,app_id`, {
        method: 'POST',
        headers: { ...sbHeaders, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(chunk)
      });
      if (!upRes.ok) {
        const errText = await upRes.text();
        throw new Error(`Supabase upsert selhal: ${errText}`);
      }
    }

    return new Response(
      JSON.stringify({
        ok: true,
        gamesUpdated: rowsToSync.length,
        achievementsUpdated
      }),
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err?.message || 'Chyba synchronizace knihovny.' }),
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
