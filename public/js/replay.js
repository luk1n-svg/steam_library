import { supabaseClient, state, escapeHtml, showToast } from './state.js';
import { getActiveSession } from './auth.js';

let replayPeriod = '2026';
let radarMetric = 'hours';
let genreCache = new Map();
let snapshots = [];

const REPLAY_IMPORT_PREFIX = 'trophychasers_imported_replay_';

const RADAR_AXES = [
  { key: 'Action', label: 'Akce' },
  { key: 'RPG', label: 'RPG' },
  { key: 'Adventure', label: 'Adventura' },
  { key: 'Strategy', label: 'Strategie' },
  { key: 'Indie', label: 'Indie' },
  { key: 'Simulation', label: 'Simulace' },
  { key: 'Shooter', label: 'Střílečky' },
  { key: 'Sports & Racing', label: 'Závody/Sport' }
];

function getImportedReplay(period) {
  if (period === 'all') return null;
  try {
    const raw = localStorage.getItem(`${REPLAY_IMPORT_PREFIX}${period}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function parseReplayMarkdown(md) {
  const getNum = (regex) => {
    const m = md.match(regex);
    return m ? parseInt(m[1].replace(/\s/g, ''), 10) : null;
  };

  // Tabulka nejhranějších her: | Hra | Podíl času | Počet relací |
  const topGames = [];
  const rowRegex = /^\|\s*([^|\n-]+?)\s*\|\s*(\d+)\s*%\s*\|\s*(\d+)\s*\|/gm;
  let match;
  while ((match = rowRegex.exec(md)) !== null) {
    topGames.push({
      name: match[1].trim(),
      sharePct: parseInt(match[2], 10),
      sessions: parseInt(match[3], 10)
    });
  }

  // Žánry ze sekce "## Nejčastější žánry"
  const genresSection = md.match(/##\s*Nejčastější žánry\s*([\s\S]*?)(?:\n##|$)/i);
  const genres = genresSection
    ? genresSection[1]
        .split('\n')
        .map(l => l.replace(/^[-*]\s*/, '').trim())
        .filter(Boolean)
    : [];

  return {
    source: 'steam_replay_md',
    year: replayPeriod === 'all' ? 2026 : Number(replayPeriod),
    importedAt: new Date().toISOString(),
    gamesPlayed: getNum(/\*\*Odehrané hry\*\*:\s*([\d\s]+)/i),
    newGames: getNum(/\*\*Nově rozehrané hry\*\*:\s*([\d\s]+)/i),
    achievementsUnlocked: getNum(/\*\*Odemčené achievementy\*\*:\s*([\d\s]+)/i),
    rareAchievements: getNum(/\*\*Vzácné achievementy\*\*:\s*([\d\s]+)/i),
    completedSets: getNum(/\*\*Dokončené sety achievementů\*\*:\s*([\d\s]+)/i),
    longestStreakDays: getNum(/\*\*Nejdelší série \(streak\)\*\*:\s*(\d+)/i),
    topGames,
    genres
  };
}

export async function handleReplayFileImport(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const targetYear = replayPeriod === 'all' ? '2026' : replayPeriod;
    const data = file.name.toLowerCase().endsWith('.json')
      ? JSON.parse(text)
      : parseReplayMarkdown(text);

    localStorage.setItem(`${REPLAY_IMPORT_PREFIX}${targetYear}`, JSON.stringify(data));
    showToast(`Steam Replay ${targetYear} byl úspěšně importován.`, 'success');
    await renderReplayView();
  } catch (err) {
    showToast('Nepodařilo se přečíst soubor: ' + err.message, 'error');
  } finally {
    if (event?.target) event.target.value = '';
  }
}

export async function clearImportedReplay() {
  if (replayPeriod === 'all') return;
  localStorage.removeItem(`${REPLAY_IMPORT_PREFIX}${replayPeriod}`);
  showToast(`Importovaná data pro ${replayPeriod} byla smazána.`, 'info');
  await renderReplayView();
}

function normalizeGenreToAxis(genres) {
  const list = Array.isArray(genres) ? genres.map(g => String(g).toLowerCase()) : [];
  const matched = new Set();
  for (const g of list) {
    if (g.includes('action') || g.includes('hack')) matched.add('Action');
    if (g.includes('rpg') || g.includes('role')) matched.add('RPG');
    if (g.includes('adventure')) matched.add('Adventure');
    if (g.includes('strategy') || g.includes('tactical')) matched.add('Strategy');
    if (g.includes('indie')) matched.add('Indie');
    if (g.includes('sim') || g.includes('farm')) matched.add('Simulation');
    if (g.includes('shooter') || g.includes('fps')) matched.add('Shooter');
    if (g.includes('sport') || g.includes('rac') || g.includes('football') || g.includes('soccer')) matched.add('Sports & Racing');
  }
  return Array.from(matched);
}

function filterGamesByPeriod(games, period) {
  if (period === 'all') return [...games];
  const year = Number(period);
  const currentYear = new Date().getFullYear();
  return games.filter(g => {
    const hrs = Number(g.playtime_hours || 0);
    if (!g.last_achievement_at) {
      // Filtr proti 5minutovým úletům (např. ETS2): bez achievementu v daném roce ignorovat hry pod 0.5 h
      return year === currentYear && hrs >= 0.5;
    }
    const d = new Date(g.last_achievement_at);
    return !Number.isNaN(d.getTime()) && d.getFullYear() === year;
  });
}

async function loadGenreCacheAndSnapshots() {
  const session = await getActiveSession();
  const userId = session?.user?.id || state.currentUser?.id;
  if (!userId) return;
  const appIds = state.userGames.map(g => g.app_id).filter(Boolean);

  if (appIds.length > 0) {
    const merged = new Map();
    const chunkSize = 200;
    for (let i = 0; i < appIds.length; i += chunkSize) {
      const chunk = appIds.slice(i, i + chunkSize);
      const { data } = await supabaseClient
        .from('game_genres')
        .select('app_id, genres')
        .in('app_id', chunk);
      (data || []).forEach(row => merged.set(Number(row.app_id), row.genres || []));
    }
    genreCache = merged;
  } else {
    genreCache = new Map();
  }

  const { data: snaps } = await supabaseClient
    .from('replay_snapshots')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  snapshots = snaps || [];
}

export async function syncReplayGenres() {
  const session = await getActiveSession();
  if (!session?.user) {
    showToast('Přihlášení vypršelo. Přihlas se prosím znovu.', 'error');
    return;
  }
  const btn = document.getElementById('replay-sync-genres-btn');
  const targets = state.userGames
    .filter(g => Number(g.playtime_hours || 0) > 0 && !genreCache.has(Number(g.app_id)))
    .slice(0, 60);

  if (targets.length === 0) {
    showToast('Všechny hrané hry už mají žánry v cache.', 'info');
    renderReplayView();
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = `Stahuji žánry (0/${targets.length})...`;
  }

  try {
    const batchSize = 15;
    for (let i = 0; i < targets.length; i += batchSize) {
      const batch = targets.slice(i, i + batchSize);
      const res = await fetch('/api/steam-genres', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appIds: batch.map(g => g.app_id) })
      });
      if (!res.ok) continue;
      const data = await res.json();
      const rows = (data.results || []).map(r => ({
        app_id: Number(r.app_id),
        genres: Array.isArray(r.genres) ? r.genres : [],
        updated_at: new Date().toISOString()
      }));
      if (rows.length > 0) {
        await supabaseClient.from('game_genres').upsert(rows, { onConflict: 'app_id' });
        rows.forEach(r => genreCache.set(r.app_id, r.genres));
      }
      if (btn) btn.textContent = `Stahuji žánry (${Math.min(i + batchSize, targets.length)}/${targets.length})...`;
    }

    showToast('Žánry byly synchronizovány.', 'success');
    renderReplayView();
  } catch (err) {
    showToast('Chyba při synchronizaci žánrů: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '↻ Synchronizovat žánry';
    }
  }
}

export async function saveReplaySnapshot() {
  const session = await getActiveSession();
  if (!session?.user) {
    showToast('Přihlášení vypršelo. Přihlas se prosím znovu.', 'error');
    return;
  }
  const periodGames = filterGamesByPeriod(state.userGames, replayPeriod);
  const imported = getImportedReplay(replayPeriod);

  const totalHours = Number(periodGames.reduce((s, g) => s + Number(g.playtime_hours || 0), 0).toFixed(1));
  const unlocked = imported?.achievementsUnlocked ?? periodGames.reduce((s, g) => s + Number(g.achievements_unlocked || 0), 0);
  const platinums = imported?.completedSets ?? periodGames.filter(g => g.is_platinum).length;
  const gamesCount = imported?.gamesPlayed ?? periodGames.length;

  const weights = {};
  RADAR_AXES.forEach(a => { weights[a.key] = 0; });
  periodGames.forEach(g => {
    const axes = normalizeGenreToAxis(genreCache.get(Number(g.app_id)));
    axes.forEach(k => { weights[k] += Number(g.playtime_hours || 0); });
  });

  const periodKey = replayPeriod === 'all' ? 'all-time' : `${replayPeriod}-snapshot`;
  const { error } = await supabaseClient
    .from('replay_snapshots')
    .upsert({
      user_id: session.user.id,
      period_key: periodKey,
      total_hours: totalHours,
      games_count: gamesCount,
      achievements_unlocked: unlocked,
      platinums_count: platinums,
      genre_weights: weights
    }, { onConflict: 'user_id,period_key' });

  if (error) {
    showToast('Nepodařilo se uložit snímek: ' + error.message, 'error');
    return;
  }

  await loadGenreCacheAndSnapshots();
  renderReplayView();
  showToast(`Snímek (${periodKey}) uložen.`, 'success');
}

function renderRadarSvg(scores) {
  const size = 320;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = 112;
  const n = RADAR_AXES.length;
  const maxVal = Math.max(1, ...scores.map(s => s.value));

  const pointAt = (idx, ratio) => {
    const angle = (-Math.PI / 2) + (idx * 2 * Math.PI) / n;
    return [cx + Math.cos(angle) * maxR * ratio, cy + Math.sin(angle) * maxR * ratio];
  };

  const rings = [0.25, 0.5, 0.75, 1].map(r => {
    const pts = RADAR_AXES.map((_, i) => pointAt(i, r).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="#263147" stroke-width="1" />`;
  }).join('');

  const spokes = RADAR_AXES.map((_, i) => {
    const [x, y] = pointAt(i, 1);
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#263147" stroke-width="1" />`;
  }).join('');

  const dataPts = scores.map((s, i) => pointAt(i, Math.min(1, s.value / maxVal)).join(',')).join(' ');
  const labels = scores.map((s, i) => {
    const [x, y] = pointAt(i, 1.24);
    const anchor = x < cx - 8 ? 'end' : x > cx + 8 ? 'start' : 'middle';
    return `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="middle" fill="#cbd5e1" font-size="11" font-weight="600">${escapeHtml(s.label)}</text>`;
  }).join('');

  return `
    <svg viewBox="0 0 ${size} ${size}" class="w-full max-w-[340px] mx-auto">
      ${rings}
      ${spokes}
      <polygon points="${dataPts}" fill="rgba(56, 189, 248, 0.24)" stroke="#38bdf8" stroke-width="2" />
      ${labels}
    </svg>
  `;
}

export async function renderReplayView() {
  if (!state.currentUser) return;
  await loadGenreCacheAndSnapshots();

  const imported = getImportedReplay(replayPeriod);
  const periodGames = filterGamesByPeriod(state.userGames, replayPeriod);
  const totalHours = periodGames.reduce((s, g) => s + Number(g.playtime_hours || 0), 0);
  const unlocked = periodGames.reduce((s, g) => s + Number(g.achievements_unlocked || 0), 0);
  const platinums = periodGames.filter(g => g.is_platinum).length;

  const badgeEl = document.getElementById('replay-source-badge');
  const clearBtn = document.getElementById('replay-clear-import-btn');
  if (badgeEl) badgeEl.classList.toggle('hidden', !imported);
  if (clearBtn) clearBtn.classList.toggle('hidden', !imported);

  const gamesLabel = document.getElementById('replay-kpi-games-label');
  const hoursLabel = document.getElementById('replay-kpi-hours-label');
  const achLabel = document.getElementById('replay-kpi-ach-label');
  const platLabel = document.getElementById('replay-kpi-plat-label');

  if (imported) {
    if (gamesLabel) gamesLabel.textContent = 'Odehrané hry (Replay)';
    if (hoursLabel) hoursLabel.textContent = imported.longestStreakDays != null ? 'Nejdelší série (streak)' : 'Odehráno';
    if (achLabel) achLabel.textContent = 'Achievementy (Replay)';
    if (platLabel) platLabel.textContent = 'Dokončené sety';

    document.getElementById('replay-kpi-games').textContent = imported.gamesPlayed ?? periodGames.length;
    document.getElementById('replay-kpi-hours').textContent = imported.longestStreakDays != null
      ? `${imported.longestStreakDays} dní`
      : `${totalHours.toFixed(1)} h`;
    document.getElementById('replay-kpi-ach').textContent = imported.achievementsUnlocked ?? unlocked;
    document.getElementById('replay-kpi-plat').textContent = imported.completedSets ?? platinums;
  } else {
    if (gamesLabel) gamesLabel.textContent = 'Hry v období';
    if (hoursLabel) hoursLabel.textContent = 'Odehráno';
    if (achLabel) achLabel.textContent = 'Achievementy';
    if (platLabel) platLabel.textContent = '100 % hry';

    document.getElementById('replay-kpi-games').textContent = periodGames.length;
    document.getElementById('replay-kpi-hours').textContent = `${totalHours.toFixed(1)} h`;
    document.getElementById('replay-kpi-ach').textContent = unlocked;
    document.getElementById('replay-kpi-plat').textContent = platinums;
  }

  const axisScores = RADAR_AXES.map(axis => {
    let val = 0;
    periodGames.forEach(g => {
      const axes = normalizeGenreToAxis(genreCache.get(Number(g.app_id)));
      if (axes.includes(axis.key)) {
        val += radarMetric === 'hours' ? Number(g.playtime_hours || 0) : 1;
      }
    });
    return { ...axis, value: val };
  });

  document.getElementById('replay-radar-container').innerHTML = renderRadarSvg(axisScores);

  const topEl = document.getElementById('replay-top-games');
  if (imported && Array.isArray(imported.topGames) && imported.topGames.length > 0) {
    topEl.innerHTML = imported.topGames.map(g => `
      <div class="space-y-1">
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold text-white truncate pr-2">${escapeHtml(g.name)}</span>
          <span class="text-slate-400 shrink-0">${g.sessions ? `${g.sessions} relací • ` : ''}${g.sharePct} %</span>
        </div>
        <div class="h-2 bg-steam-bg rounded-full overflow-hidden border border-steam-border">
          <div class="h-full bg-emerald-400" style="width:${Math.min(100, g.sharePct)}%"></div>
        </div>
      </div>
    `).join('');
  } else {
    const topGames = [...periodGames]
      .sort((a, b) => Number(b.playtime_hours || 0) - Number(a.playtime_hours || 0))
      .slice(0, 8);

    if (topGames.length === 0) {
      topEl.innerHTML = '<p class="text-xs text-slate-400">Pro zvolené období nejsou k dispozici žádná data.</p>';
    } else {
      topEl.innerHTML = topGames.map(g => {
        const hrs = Number(g.playtime_hours || 0);
        const pct = totalHours > 0 ? Math.min(100, Math.round((hrs / totalHours) * 100)) : 0;
        return `
          <div class="space-y-1">
            <div class="flex items-center justify-between text-xs">
              <span class="font-semibold text-white truncate pr-2">${escapeHtml(g.name)}</span>
              <span class="text-slate-400 shrink-0">${hrs} h (${pct} %)</span>
            </div>
            <div class="h-2 bg-steam-bg rounded-full overflow-hidden border border-steam-border">
              <div class="h-full bg-sky-400" style="width:${pct}%"></div>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  const snapsEl = document.getElementById('replay-snapshots-list');
  if (snapshots.length === 0) {
    snapsEl.innerHTML = '<p class="text-xs text-slate-500">Zatím žádné uložené snímky období.</p>';
  } else {
    snapsEl.innerHTML = snapshots.map(s => `
      <div class="flex items-center justify-between text-xs bg-steam-bg border border-steam-border rounded-xl px-3.5 py-2.5">
        <span class="font-semibold text-white">${escapeHtml(s.period_key)}</span>
        <span class="text-slate-300">${s.games_count} her • ${Number(s.total_hours).toFixed(1)} h • 🏆 ${s.platinums_count}</span>
      </div>
    `).join('');
  }
}

export function setReplayPeriod(period) {
  replayPeriod = period;
  document.querySelectorAll('.replay-period-btn').forEach(btn => {
    const active = btn.dataset.period === period;
    btn.className = `replay-period-btn px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
      active ? 'bg-sky-500 text-slate-950 border-sky-400' : 'bg-steam-bg text-slate-300 border-steam-border hover:text-white'
    }`;
  });
  renderReplayView();
}

export function setRadarMetric(metric) {
  radarMetric = metric;
  document.querySelectorAll('.radar-metric-btn').forEach(btn => {
    const active = btn.dataset.metric === metric;
    btn.className = `radar-metric-btn px-2.5 py-1 rounded-lg bg-steam-bg border cursor-pointer transition ${
      active ? 'border-sky-400/50 text-sky-400' : 'border-steam-border text-slate-300 hover:text-white'
    }`;
  });
  renderReplayView();
}

window.setReplayPeriod = setReplayPeriod;
window.setRadarMetric = setRadarMetric;
window.syncReplayGenres = syncReplayGenres;
window.saveReplaySnapshot = saveReplaySnapshot;
window.handleReplayFileImport = handleReplayFileImport;
window.clearImportedReplay = clearImportedReplay;