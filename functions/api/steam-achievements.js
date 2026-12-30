const STEAM_TIMEOUT_MS = 6000;

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8',
    ...extra
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders()
  });
}

async function fetchJsonWithTimeout(url, timeoutMs = STEAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSingleGameAchievements(apiKey, steamId, appId) {
  const playerUrl =
    `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v1/` +
    `?key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId)}&appid=${appId}&l=czech`;
  const schemaUrl =
    `https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/` +
    `?key=${encodeURIComponent(apiKey)}&appid=${appId}&l=czech`;

  const [playerJson, schemaJson] = await Promise.all([
    fetchJsonWithTimeout(playerUrl),
    fetchJsonWithTimeout(schemaUrl)
  ]);

  const rawList = playerJson?.playerstats?.achievements;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return {
      app_id: appId,
      achievements_unlocked: 0,
      achievements_total: 0,
      last_achievement_at: null,
      achievements: []
    };
  }

  const schemaList = schemaJson?.game?.availableGameStats?.achievements || [];
  const schemaMap = new Map(
    schemaList
      .filter(item => item && item.name)
      .map(item => [item.name, item])
  );

  let unlockedCount = 0;
  let maxUnlockTime = 0;

  const achievements = rawList.map(ach => {
    const apiname = ach.apiname || ach.name || '';
    const meta = schemaMap.get(apiname) || {};
    const achieved = Number(ach.achieved) === 1 || ach.achieved === true;
    const unlocktime = Number(ach.unlocktime || 0);

    if (achieved) {
      unlockedCount += 1;
      if (unlocktime > maxUnlockTime) maxUnlockTime = unlocktime;
    }

    const displayName = meta.displayName || ach.name || apiname || 'Achievement';
    const description = meta.description || ach.description || '';
    const hidden = Boolean(meta.hidden);

    return {
      apiname,
      name: displayName,
      displayName,
      description,
      hidden,
      achieved,
      unlocked: achieved,
      unlocktime,
      icon: meta.icon || '',
      icongray: meta.icongray || ''
    };
  });

  return {
    app_id: appId,
    achievements_unlocked: unlockedCount,
    achievements_total: achievements.length,
    last_achievement_at: maxUnlockTime > 0 ? new Date(maxUnlockTime * 1000).toISOString() : null,
    achievements
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const body = await request.json().catch(() => ({}));
    const steamId = String(body?.steamId || body?.steamid || '').trim();
    const rawIds = Array.isArray(body?.appIds)
      ? body.appIds
      : (body?.appId ? [body.appId] : []);

    const appIds = [...new Set(rawIds.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0))].slice(0, 15);

    if (!/^\d{17}$/.test(steamId)) {
      return jsonResponse({ error: 'Neplatné nebo chybějící steamId (očekáváno 17 číslic).' }, 400);
    }
    if (appIds.length === 0) {
      return jsonResponse({ error: 'Chybí appIds.' }, 400);
    }

    const apiKey = env?.STEAM_API_KEY;
    if (!apiKey) {
      return jsonResponse({ error: 'Na serveru chybí STEAM_API_KEY.' }, 500);
    }

    const results = [];
    const batchSize = 5;
    for (let i = 0; i < appIds.length; i += batchSize) {
      const batch = appIds.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map(appId => fetchSingleGameAchievements(apiKey, steamId, appId))
      );
      results.push(...batchResults);
    }

    return jsonResponse({
      steamId,
      results
    });
  } catch (err) {
    return jsonResponse({ error: err?.message || 'Chyba při načítání achievementů.' }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders()
  });
}
