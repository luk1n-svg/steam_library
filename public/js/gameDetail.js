import {
  supabaseClient,
  state,
  escapeHtml,
  showToast,
  fetchAiEstimateForGame,
  handleImgError
} from './state.js';
import { getActiveSession } from './auth.js';
import {
  getEffectiveEstimate,
  getCustomPlatinumHours,
  setCustomPlatinumHours,
  updateStats,
  renderGames
} from './library.js';
import { renderAchievementsTable } from './achievements.js';

export let activeDetailAppId = null;
let currentDetailAchievements = [];

function resolveSteamId() {
  const userId = state.currentUser?.id;
  const candidates = [
    state.steamId,
    state.userProfile?.steam_id,
    state.userProfile?.steamid,
    state.userProfile?.steam_url,
    state.userProfile?.steam_profile_url,
    state.currentUser?.user_metadata?.steam_id,
    userId ? localStorage.getItem(`steam_id_${userId}`) : null
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const match = String(raw).trim().match(/\b(7656119\d{10})\b/);
    if (match) return match[1];
  }
  return '';
}

function formatDateCs(isoValue) {
  if (!isoValue) return '';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('cs-CZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

function ensureEstimateButton() {
  const input = document.getElementById('detail-custom-hours-input');
  if (!input || document.getElementById('detail-calc-estimate-btn')) return;

  const btn = document.createElement('button');
  btn.id = 'detail-calc-estimate-btn';
  btn.type = 'button';
  btn.textContent = '⏱ Vypočítat čas';
  btn.className =
    'px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border-sky-400/40 shrink-0';
  btn.addEventListener('click', () => {
    void recalculateGameEstimate();
  });

  input.parentElement?.appendChild(btn);
}

function ensureExternalLinks(safeAppId, gameName) {
  const steamLink = document.getElementById('detail-steam-link');
  if (!steamLink || !steamLink.parentElement) return;

  const hltbUrl = `https://howlongtobeat.com/?q=${encodeURIComponent(gameName || '')}`;
  const shUrl = `https://steamhunters.com/apps/${safeAppId}/achievements`;

  let hltbLink = document.getElementById('detail-hltb-link');
  if (!hltbLink) {
    hltbLink = document.createElement('a');
    hltbLink.id = 'detail-hltb-link';
    hltbLink.target = '_blank';
    hltbLink.rel = 'noopener noreferrer';
    hltbLink.textContent = 'HowLongToBeat ↗';
    hltbLink.className =
      'px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-steam-card hover:bg-steam-hover text-amber-300 border border-amber-400/30 transition shrink-0';
    steamLink.insertAdjacentElement('afterend', hltbLink);
  }
  hltbLink.href = hltbUrl;

  let shLink = document.getElementById('detail-steamhunters-link');
  if (!shLink) {
    shLink = document.createElement('a');
    shLink.id = 'detail-steamhunters-link';
    shLink.target = '_blank';
    shLink.rel = 'noopener noreferrer';
    shLink.textContent = 'SteamHunters ↗';
    shLink.className =
      'px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-steam-card hover:bg-steam-hover text-emerald-300 border border-emerald-400/30 transition shrink-0';
    hltbLink.insertAdjacentElement('afterend', shLink);
  }
  shLink.href = shUrl;
}

function extractAchievementsPayload(data, appId) {
  if (Array.isArray(data)) return { achievements: data, entry: null };

  const entry = Array.isArray(data?.results)
    ? data.results.find(r => Number(r.app_id ?? r.appId) === appId) || data.results[0]
    : data;

  const candidates = [
    entry?.achievements,
    entry?.items,
    entry?.list,
    entry?.details,
    entry?.achievement_list,
    entry?.playerstats?.achievements,
    data?.achievements,
    data?.items,
    data?.list,
    data?.playerstats?.achievements
  ];

  const achievements = candidates.find(arr => Array.isArray(arr) && arr.length > 0) || [];
  return { achievements, entry };
}

function getCachedAchievements(game, appId) {
  const fromState = state.achievementsByApp?.[appId];
  if (Array.isArray(fromState) && fromState.length > 0) return fromState;

  if (Array.isArray(game?.achievements) && game.achievements.length > 0) {
    return game.achievements;
  }
  if (Array.isArray(game?.achievements_cache) && game.achievements_cache.length > 0) {
    return game.achievements_cache;
  }
  return [];
}

function buildGoogleGuideUrl(gameName, achName) {
  const q = `${gameName || ''} "${achName}" achievement guide`.trim();
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

function buildAiGuideUrl(gameName, achName, desc) {
  const descPart = desc ? ` (${desc})` : '';
  const q = `Jak splnit achievement "${achName}"${descPart} ve hře ${gameName || ''}? Dej mi stručný návod krok za krokem.`;
  return `https://gemini.google.com/app?q=${encodeURIComponent(q)}`;
}

function syncDetailStats(game) {
  if (!game) return;
  const safeAppId = Number(game.app_id);
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  const pct = total > 0
    ? Math.min(100, Math.round((unlocked / total) * 100))
    : (game.is_platinum ? 100 : 0);

  const est = getEffectiveEstimate(game);
  const remainingText = game.is_platinum
    ? '0 h (100 %)'
    : (est.status === 'ok' ? est.label : '—');

  const platBtn = document.getElementById('detail-platinum-btn');
  if (platBtn) {
    platBtn.className = game.is_platinum
      ? 'px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer bg-amber-400/20 text-amber-300 border-amber-400/50'
      : 'px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer bg-steam-card hover:bg-steam-hover text-slate-200 border-steam-border';
    platBtn.textContent = game.is_platinum ? '🏆 Platina (100 %)' : '🏆 Platina';
  }

  document.getElementById('detail-playtime').textContent = `${Number(game.playtime_hours || 0)} hod.`;
  document.getElementById('detail-remaining-hours').textContent = remainingText;
  document.getElementById('detail-ach-count').textContent = total > 0 ? `${unlocked} / ${total}` : 'Bez ach.';
  document.getElementById('detail-progress-pct').textContent = `${pct} %`;
  document.getElementById('detail-progress-bar').style.width = `${pct}%`;

  const formattedDate = formatDateCs(game.last_achievement_at);
  document.getElementById('detail-last-ach').textContent = formattedDate
    ? `Poslední achievement: ${formattedDate}`
    : '';

  const customHours = getCustomPlatinumHours(safeAppId);
  const customInput = document.getElementById('detail-custom-hours-input');
  if (customInput && document.activeElement !== customInput) {
    customInput.value = customHours !== null ? String(customHours) : '';
  }
}

export function renderDetailAchievements(achievements) {
  const listEl = document.getElementById('detail-achievements-list');
  if (!listEl) return;

  const game = state.userGames.find(g => Number(g.app_id) === Number(activeDetailAppId));
  const gameName = game?.name || document.getElementById('detail-title')?.textContent || '';

  const filterMode = document.getElementById('detail-ach-filter')?.value || 'all';
  const query = (document.getElementById('detail-ach-search')?.value || '').trim().toLowerCase();

  let items = Array.isArray(achievements) ? [...achievements] : [];
  const totalBeforeFilter = items.length;

  if (filterMode === 'unlocked') {
    items = items.filter(a => Boolean(a.achieved ?? a.unlocked));
  } else if (filterMode === 'locked') {
    items = items.filter(a => !Boolean(a.achieved ?? a.unlocked));
  }

  if (query) {
    items = items.filter(a => {
      const name = String(a.name || a.displayName || '').toLowerCase();
      const desc = String(a.description || '').toLowerCase();
      return name.includes(name) && (name.includes(query) || desc.includes(query));
    });
  }

  if (items.length === 0) {
    const hasActiveFilter = filterMode !== 'all' || Boolean(query);
    const message = totalBeforeFilter > 0 && hasActiveFilter
      ? 'Žádné achievementy neodpovídají filtru.'
      : 'Detailní seznam achievementů není k dispozici (hra nemusí mít veřejné statistiky nebo nemá achievementy).';
    listEl.innerHTML =
      `<div class="p-5 text-center text-xs text-slate-400 bg-steam-bg/60 border border-steam-border rounded-xl">${escapeHtml(message)}</div>`;
    return;
  }

  listEl.innerHTML = items.map(ach => {
    const unlocked = Boolean(ach.achieved ?? ach.unlocked);
    const name = ach.displayName || ach.name || ach.apiname || 'Achievement';
    const desc = ach.description || '';
    const iconUrl = unlocked
      ? (ach.icon || ach.icongray || '')
      : (ach.icongray || ach.icon || '');
    const unlockDate = ach.unlocktime
      ? formatDateCs(typeof ach.unlocktime === 'number' ? ach.unlocktime * 1000 : ach.unlocktime)
      : (ach.unlocked_at ? formatDateCs(ach.unlocked_at) : '');

    const googleUrl = buildGoogleGuideUrl(gameName, name);
    const aiUrl = buildAiGuideUrl(gameName, name, desc);

    return `
      <div class="flex items-center gap-3.5 p-3 rounded-xl border ${
        unlocked
          ? 'bg-steam-bg/90 border-sky-500/30'
          : 'bg-steam-bg/50 border-steam-border/70 opacity-80'
      }">
        ${iconUrl
          ? `<img src="${escapeHtml(iconUrl)}" alt="" class="w-11 h-11 rounded-lg object-cover shrink-0 border border-steam-border bg-steam-surface" />`
          : `<div class="w-11 h-11 rounded-lg shrink-0 border border-steam-border bg-steam-surface flex items-center justify-center text-base">${unlocked ? '🏆' : '🔒'}</div>`
        }
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs sm:text-sm font-bold text-white truncate">${escapeHtml(name)}</span>
            <span class="text-[11px] font-semibold shrink-0 ${unlocked ? 'text-emerald-400' : 'text-slate-500'}">
              ${unlocked ? (unlockDate ? `✓ ${unlockDate}` : '✓ Splněno') : 'Nesplněno'}
            </span>
          </div>
          ${desc ? `<p class="text-xs text-slate-400 mt-0.5 line-clamp-2">${escapeHtml(desc)}</p>` : ''}
          <div class="flex flex-wrap items-center gap-2 mt-2">
            <a href="${escapeHtml(googleUrl)}" target="_blank" rel="noopener noreferrer"
              class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-steam-surface hover:bg-steam-hover text-slate-200 border border-steam-border transition">
              Google Guide ↗
            </a>
            <a href="${escapeHtml(aiUrl)}" target="_blank" rel="noopener noreferrer"
              class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 transition">
              AI Guide ↗
            </a>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

export function filterDetailAchievements() {
  renderDetailAchievements(currentDetailAchievements);
}

export async function openGameDetailModal(appId) {
  const safeAppId = Number(appId);
  const game = state.userGames.find(g => Number(g.app_id) === safeAppId);
  if (!game) return;

  activeDetailAppId = safeAppId;

  const modal = document.getElementById('game-detail-modal');
  const banner = document.getElementById('detail-banner-img');
  if (banner) {
    banner.dataset.step = '0';
    banner.src = `https://cdn.akamai.steamstatic.com/steam/apps/${safeAppId}/library_hero.jpg`;
    banner.onerror = () => handleImgError(banner, safeAppId, game.name || '', false);
  }

  document.getElementById('detail-title').textContent = game.name || 'Detail hry';
  document.getElementById('detail-appid').textContent = `AppID: ${safeAppId}`;
  document.getElementById('detail-steam-link').href = `https://store.steampowered.com/app/${safeAppId}`;

  ensureExternalLinks(safeAppId, game.name || '');

  const filterEl = document.getElementById('detail-ach-filter');
  const searchEl = document.getElementById('detail-ach-search');
  if (filterEl) filterEl.value = 'all';
  if (searchEl) searchEl.value = '';

  syncDetailStats(game);
  ensureEstimateButton();

  const cached = getCachedAchievements(game, safeAppId);
  currentDetailAchievements = cached;

  if (cached.length > 0) {
    renderDetailAchievements(currentDetailAchievements);
  } else if (Number(game.achievements_total || 0) > 0 && resolveSteamId()) {
    modal?.classList.remove('hidden');
    await refreshGameAchievements();
    return;
  } else {
    document.getElementById('detail-achievements-list').innerHTML =
      '<div class="p-6 text-center text-xs text-slate-400">Klikni na „↻ Obnovit achievementy“ pro načtení detailního seznamu ze Steamu.</div>';
  }

  modal?.classList.remove('hidden');

  if (!game.is_platinum && !state.aiEstimates?.[safeAppId]) {
    fetchAiEstimateForGame(safeAppId, game.name || `App ${safeAppId}`)
      .then(hours => {
        if (hours && activeDetailAppId === safeAppId) {
          syncDetailStats(game);
          renderGames();
        }
      })
      .catch(() => {});
  }
}

export function closeGameDetailModal() {
  document.getElementById('game-detail-modal')?.classList.add('hidden');
  activeDetailAppId = null;
  currentDetailAchievements = [];
}

export async function refreshGameAchievements() {
  if (!activeDetailAppId) return;
  const appId = Number(activeDetailAppId);
  const game = state.userGames.find(g => Number(g.app_id) === appId);
  if (!game) return;

  const steamId = resolveSteamId();
  if (!steamId) {
    showToast('Chybí Steam ID. Nejdříve načti knihovnu přes odkaz na Steam profil.', 'error');
    return;
  }

  const btn = document.getElementById('detail-refresh-ach-btn');
  const listEl = document.getElementById('detail-achievements-list');

  if (btn) {
    btn.disabled = true;
    btn.textContent = '↻ Načítám...';
  }
  if (listEl) {
    listEl.innerHTML = '<div class="p-6 text-center text-xs text-slate-400">Načítám achievementy ze Steamu...</div>';
  }

  try {
    const res = await fetch('/api/steam-achievements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ steamId, appIds: [appId], includeDetails: true })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Chyba API (${res.status})`);
    }

    const data = await res.json();
    let { achievements, entry } = extractAchievementsPayload(data, appId);

    if (achievements.length === 0) {
      const fallbackRes = await fetch('/api/steam-game-achievements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ steamId, appId })
      });

      if (fallbackRes.ok) {
        const fallbackData = await fallbackRes.json().catch(() => null);
        const extracted = extractAchievementsPayload(fallbackData, appId);
        if (extracted.achievements.length > 0) {
          achievements = extracted.achievements;
          entry = extracted.entry || fallbackData;
        }
      }
    }

    if (entry) {
      const total = Number(entry.achievements_total ?? achievements.length ?? game.achievements_total ?? 0);
      const unlocked = Number(
        entry.achievements_unlocked ??
        achievements.filter(a => Boolean(a.achieved ?? a.unlocked)).length ??
        game.achievements_unlocked ??
        0
      );
      const lastAch = entry.last_achievement_at || game.last_achievement_at || null;
      const isPlatinum = Boolean(game.is_platinum || (total > 0 && unlocked >= total));

      game.achievements_total = total;
      game.achievements_unlocked = unlocked;
      game.last_achievement_at = lastAch;
      game.is_platinum = isPlatinum;

      const session = await getActiveSession();
      if (session?.user?.id) {
        await supabaseClient
          .from('user_games')
          .update({
            achievements_total: total,
            achievements_unlocked: unlocked,
            last_achievement_at: lastAch,
            is_platinum: isPlatinum
          })
          .eq('user_id', session.user.id)
          .eq('app_id', appId);
      }
    }

    currentDetailAchievements = achievements;
    if (!state.achievementsByApp) state.achievementsByApp = {};
    state.achievementsByApp[appId] = achievements;

    syncDetailStats(game);
    renderDetailAchievements(currentDetailAchievements);
    updateStats();
    renderGames();
    renderAchievementsTable();
    showToast('Achievementy byly aktualizovány.', 'success');
  } catch (err) {
    if (listEl) {
      listEl.innerHTML = `<div class="p-5 text-center text-xs text-rose-300 bg-rose-950/30 border border-rose-500/30 rounded-xl">${escapeHtml(err.message || 'Nepodařilo se načíst achievementy.')}</div>`;
    }
    showToast(err.message || 'Chyba při obnově achievementů.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '↻ Obnovit achievementy';
    }
  }
}

export async function recalculateGameEstimate() {
  if (!activeDetailAppId) return;
  const appId = Number(activeDetailAppId);
  const game = state.userGames.find(g => Number(g.app_id) === appId);
  if (!game) return;

  const btn = document.getElementById('detail-calc-estimate-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏱ Počítám...';
  }

  try {
    const hours = await fetchAiEstimateForGame(appId, game.name || `App ${appId}`, { force: true });
    if (state.aiEstimates && hours != null) {
      state.aiEstimates[appId] = hours;
    }
    syncDetailStats(game);
    updateStats();
    renderGames();
    showToast(
      hours != null ? `Odhad aktualizován: ${hours} h.` : 'Odhad se nepodařilo spočítat.',
      hours != null ? 'success' : 'error'
    );
  } catch (err) {
    showToast(err?.message || 'Chyba při výpočtu odhadu.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '⏱ Vypočítat čas';
    }
  }
}

export function handleSaveDetailCustomHours() {
  if (!activeDetailAppId) return;
  const appId = Number(activeDetailAppId);
  const game = state.userGames.find(g => Number(g.app_id) === appId);
  if (!game) return;

  const input = document.getElementById('detail-custom-hours-input');
  const raw = input?.value?.trim() || '';
  const num = raw ? Number(raw) : null;

  if (raw && (!Number.isFinite(num) || num <= 0)) {
    showToast('Zadej kladný počet hodin.', 'error');
    return;
  }

  setCustomPlatinumHours(appId, num);
  syncDetailStats(game);
  renderGames();
  showToast(num ? `Vlastní odhad (${num} h) uložen.` : 'Vlastní odhad zrušen.', 'success');
}
