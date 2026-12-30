import {
  supabaseClient,
  state,
  escapeHtml,
  showToast,
  loadAiEstimates,
  fetchAiEstimateForGame,
  estimateRemainingHours
} from './state.js';
import { getActiveSession } from './auth.js';
import { renderAchievementsTable } from './achievements.js';

let isBulkEstimating = false;
let bulkProgressHideTimer = null;
let bulkAbortController = null;

const FILTER_STORAGE_KEY = 'tc_library_filters_v1';

const DEFAULT_VIEW_FILTERS = {
  platinumMode: 'all', // 'all' | 'hide_platinum' | 'only_platinum'
  progressMode: 'all', // 'all' | 'started' | 'near_done' | 'unplayed'
  estimateMode: 'all', // 'all' | 'has_estimate' | 'no_estimate' | 'short_eta' | 'custom'
  missingMax: 'all',   // 'all' | '5' | '15' | '50'
  sort: 'hours'
};

function getViewBucketKey(filter = state.activeFilter) {
  if (filter === 'platinum') return 'platinum';
  if (typeof filter === 'string' && filter.startsWith('list:')) return 'custom_list';
  return 'all';
}

function readAllSavedFilters() {
  try {
    const raw = localStorage.getItem(FILTER_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeAllSavedFilters(map) {
  try {
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignorovat chyby storage
  }
}

function getActiveViewFilters() {
  const bucket = getViewBucketKey();
  const saved = readAllSavedFilters()[bucket] || {};
  const merged = { ...DEFAULT_VIEW_FILTERS, ...saved };

  if (bucket === 'platinum') {
    merged.platinumMode = 'only_platinum';
  }
  return merged;
}

function setActiveViewFilters(patch) {
  const bucket = getViewBucketKey();
  const all = readAllSavedFilters();
  const current = { ...DEFAULT_VIEW_FILTERS, ...(all[bucket] || {}), ...patch };
  if (bucket === 'platinum') {
    current.platinumMode = 'only_platinum';
  }
  all[bucket] = current;
  writeAllSavedFilters(all);
}

function syncFilterToolbarUI() {
  const bucket = getViewBucketKey();
  const cfg = getActiveViewFilters();

  const platGroup = document.getElementById('filter-platinum-group');
  if (platGroup) {
    platGroup.classList.toggle('hidden', bucket === 'platinum');
  }

  const estRow = document.getElementById('filter-estimate-row');
  if (estRow) {
    estRow.classList.toggle('hidden', bucket === 'platinum');
  }

  document.querySelectorAll('.plat-filter-btn').forEach(btn => {
    const active = btn.dataset.platMode === cfg.platinumMode;
    btn.className = active
      ? 'plat-filter-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-sky-500/20 text-sky-300 border border-sky-400/40 cursor-pointer'
      : 'plat-filter-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-steam-bg text-slate-300 border border-steam-border hover:text-white cursor-pointer';
  });

  document.querySelectorAll('.prog-filter-btn').forEach(btn => {
    const active = btn.dataset.progMode === cfg.progressMode;
    btn.className = active
      ? 'prog-filter-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-sky-500/20 text-sky-300 border border-sky-400/40 cursor-pointer'
      : 'prog-filter-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-steam-bg text-slate-300 border border-steam-border hover:text-white cursor-pointer';
  });

  document.querySelectorAll('.est-filter-btn').forEach(btn => {
    const active = btn.dataset.estMode === cfg.estimateMode;
    btn.className = active
      ? 'est-filter-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-sky-500/20 text-sky-300 border border-sky-400/40 cursor-pointer'
      : 'est-filter-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-steam-bg text-slate-300 border border-steam-border hover:text-white cursor-pointer';
  });

  const missingSelect = document.getElementById('filter-missing-select');
  if (missingSelect) missingSelect.value = cfg.missingMax;

  const sortSelect = document.getElementById('sort-select');
  if (sortSelect && cfg.sort) sortSelect.value = cfg.sort;
}

export function setPlatinumFilterMode(mode) {
  setActiveViewFilters({ platinumMode: mode });
  syncFilterToolbarUI();
  renderGames();
}

export function setProgressFilterMode(mode) {
  setActiveViewFilters({ progressMode: mode });
  syncFilterToolbarUI();
  renderGames();
}

export function setEstimateFilterMode(mode) {
  setActiveViewFilters({ estimateMode: mode });
  syncFilterToolbarUI();
  renderGames();
}

export function setMissingPreset(value) {
  setActiveViewFilters({ missingMax: value || 'all' });
  renderGames();
}

export function resetLibraryFilters() {
  const bucket = getViewBucketKey();
  const all = readAllSavedFilters();
  delete all[bucket];
  writeAllSavedFilters(all);

  const searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.value = '';

  syncFilterToolbarUI();
  renderGames();
  showToast('Filtry pro tento pohled byly resetovány.', 'info');
}

function getGameCompletionPercent(game) {
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  if (total > 0) return (unlocked / total) * 100;
  return game.is_platinum ? 100 : 0;
}

function getMissingAchievementsCount(game) {
  if (game.is_platinum) return 0;
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  return total > unlocked ? (total - unlocked) : 0;
}

function getCustomHoursStorageKey(userId = state.currentUser?.id) {
  return `tc_custom_platinum_hours_${userId || 'anon'}`;
}

export function getCustomPlatinumHours(appId, userId = state.currentUser?.id) {
  try {
    const raw = localStorage.getItem(getCustomHoursStorageKey(userId));
    if (!raw) return null;
    const map = JSON.parse(raw);
    const val = Number(map?.[Number(appId)]);
    return Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

export function setCustomPlatinumHours(appId, hours, userId = state.currentUser?.id) {
  try {
    const key = getCustomHoursStorageKey(userId);
    const raw = localStorage.getItem(key);
    const map = raw ? JSON.parse(raw) : {};
    const num = Number(hours);
    if (Number.isFinite(num) && num > 0) {
      map[Number(appId)] = num;
    } else {
      delete map[Number(appId)];
    }
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Ignorovat chyby storage
  }
}

export function getEffectiveEstimate(game, userId = state.currentUser?.id) {
  const customTotal = getCustomPlatinumHours(game.app_id, userId);
  const played = Number(game.playtime_hours || 0);

  if (game.is_platinum) {
    return { status: 'done', label: 'Hotovo', hours: 0, source: 'done' };
  }

  if (customTotal !== null) {
    const remaining = Math.max(0.5, customTotal - played);
    const rounded = remaining < 10 ? remaining.toFixed(1) : Math.round(remaining);
    return {
      status: 'ok',
      label: `~${rounded} h`,
      hours: remaining,
      totalAi: customTotal,
      source: 'custom'
    };
  }

  return estimateRemainingHours(game);
}

export function updateStats() {
  const total = state.userGames.length;
  const plats = state.userGames.filter(g => g.is_platinum).length;

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText('stat-total-games', total);
  setText('stat-platinum-games', plats);
  setText('count-all', total);
  setText('count-platinum', plats);

  state.customLists.forEach(list => {
    const count = state.listItems.filter(item => item.list_id === list.id).length;
    const badge = document.getElementById(`list-count-${list.id}`);
    if (badge) badge.textContent = count;
  });
}

export async function handleSteamImport(event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();

  if (window.location.search === '?') {
    window.history.replaceState({}, '', window.location.pathname);
  }

  const session = await getActiveSession();
  const userId = session?.user?.id || state.currentUser?.id;
  if (!userId) {
    showToast('Pro načtení knihovny se nejprve přihlas.', 'error');
    return;
  }

  const desktopInput = document.getElementById('steam-url-input');
  const mobileInput = document.getElementById('steam-url-input-mobile');
  const activeInput = document.activeElement === mobileInput ? mobileInput : desktopInput;
  const profileUrl = (activeInput?.value || desktopInput?.value || mobileInput?.value || '').trim();

  if (!profileUrl) {
    showToast('Zadej prosím odkaz nebo ID Steam profilu.', 'error');
    return;
  }

  if (desktopInput && !desktopInput.value) desktopInput.value = profileUrl;
  if (mobileInput && !mobileInput.value) mobileInput.value = profileUrl;

  const btn = document.getElementById('import-btn');
  const mobileBtn = document.getElementById('import-btn-mobile');
  const loadingEl = document.getElementById('loading-state');

  if (btn) btn.disabled = true;
  if (mobileBtn) mobileBtn.disabled = true;
  loadingEl?.classList.remove('hidden');

  try {
    const res = await fetch('/api/steam-library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Chyba Steam API (${res.status}).`);
    }

    const games = Array.isArray(data?.games) ? data.games : [];
    const steamId = String(data?.steamId || '');

    state.steamId = steamId;
    try {
      localStorage.setItem(`steam_url_${userId}`, profileUrl);
      if (steamId) localStorage.setItem(`steam_id_${userId}`, steamId);
    } catch {
      // Ignorovat chyby storage
    }

    // Best-effort uložení SteamID64 do profiles, aby fungovalo obnovování achievementů v Partě
    if (steamId) {
      try {
        const { error: profErr } = await supabaseClient
          .from('profiles')
          .update({ steam_id: steamId })
          .eq('id', userId);
        if (!profErr && state.userProfile) {
          state.userProfile.steam_id = steamId;
        }
      } catch {
        // Ignorovat, pokud sloupec steam_id v DB ještě neexistuje
      }
    }

    const existingMap = new Map(
      (state.userGames || []).map(g => [Number(g.app_id), g])
    );

    const payload = games.map(g => {
      const appId = Number(g.app_id);
      const existing = existingMap.get(appId);
      const apiTotal = Number(g.achievements_total || 0);
      const apiUnlocked = Number(g.achievements_unlocked || 0);
      const existingTotal = Number(existing?.achievements_total || 0);
      const existingUnlocked = Number(existing?.achievements_unlocked || 0);
      return {
        user_id: userId,
        app_id: appId,
        name: g.name,
        playtime_hours: Number(g.playtime_hours || 0),
        achievements_unlocked: apiTotal > 0 ? Math.max(apiUnlocked, existingUnlocked) : existingUnlocked,
        achievements_total: apiTotal > 0 ? Math.max(apiTotal, existingTotal) : existingTotal,
        last_achievement_at: g.last_achievement_at || existing?.last_achievement_at || null,
        is_platinum: Boolean(existing?.is_platinum || false),
        rating: existing?.rating ?? null,
        note: existing?.note ?? ''
      };
    });

    const batchSize = 200;
    for (let i = 0; i < payload.length; i += batchSize) {
      const batch = payload.slice(i, i + batchSize);
      const { error: upErr } = await supabaseClient
        .from('user_games')
        .upsert(batch, { onConflict: 'user_id,app_id' });
      if (upErr) throw upErr;
    }

    await loadUserData();
    showToast(`Načteno a uloženo ${games.length} her ze Steamu.`, 'success');
  } catch (err) {
    console.error('[Steam Import]', err);
    showToast(err?.message || 'Nepodařilo se načíst Steam knihovnu.', 'error');
  } finally {
    loadingEl?.classList.add('hidden');
    if (btn) btn.disabled = false;
    if (mobileBtn) mobileBtn.disabled = false;
  }
}

async function fetchAllUserGames(userId) {
  const allRows = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabaseClient
      .from('user_games')
      .select('*')
      .eq('user_id', userId)
      .range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    allRows.push(...data);
    if (data.length < pageSize) break;
  }
  return allRows;
}

export async function loadUserData() {
  const session = await getActiveSession();
  const userId = session?.user?.id || state.currentUser?.id;
  if (!userId) return;

  const loadingEl = document.getElementById('loading-state');
  loadingEl?.classList.remove('hidden');

  try {
    const [gamesData, listsRes] = await Promise.all([
      fetchAllUserGames(userId),
      supabaseClient
        .from('custom_lists')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true }),
      loadAiEstimates()
    ]);

    if (listsRes.error) throw listsRes.error;

    state.userGames = gamesData || [];
    state.customLists = listsRes.data || [];

    const listIds = state.customLists.map(l => l.id);
    if (listIds.length > 0) {
      const { data: itemsData, error: itemsErr } = await supabaseClient
        .from('list_items')
        .select('*')
        .in('list_id', listIds);
      if (itemsErr) throw itemsErr;
      state.listItems = itemsData || [];
    } else {
      state.listItems = [];
    }

    updateStats();
    renderCustomListsNav();
    syncFilterToolbarUI();
    renderGames();
  } catch (err) {
    showToast('Chyba při načítání knihovny: ' + (err?.message || err), 'error');
  } finally {
    loadingEl?.classList.add('hidden');
  }
}

export function renderCustomListsNav() {
  const nav = document.getElementById('custom-lists-nav');
  if (!nav) return;

  if (state.customLists.length === 0) {
    nav.innerHTML = '<p class="px-3 py-2 text-xs text-slate-500 italic">Zatím žádné vlastní seznamy</p>';
    return;
  }

  nav.innerHTML = state.customLists.map(list => {
    const isActive = state.activeFilter === `list:${list.id}`;
    const count = state.listItems.filter(i => i.list_id === list.id).length;
    return `
      <div class="group flex items-center justify-between rounded-xl ${
        isActive ? 'bg-sky-500/15 border border-sky-500/30' : 'hover:bg-steam-card border border-transparent'
      }">
        <button onclick="selectFilter('list:${list.id}')"
          class="flex-1 flex items-center justify-between px-3 py-2 text-sm font-medium text-left cursor-pointer ${
            isActive ? 'text-sky-300' : 'text-slate-300'
          }">
          <span class="flex items-center gap-2.5 truncate">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${escapeHtml(list.color || '#38bdf8')}"></span>
            <span class="truncate">${escapeHtml(list.name)}</span>
          </span>
          <span id="list-count-${list.id}" class="text-xs px-2 py-0.5 rounded-full bg-steam-bg text-slate-400 ml-2">${count}</span>
        </button>
        <button onclick="deleteCustomList('${list.id}')" title="Smazat seznam"
          class="opacity-0 group-hover:opacity-100 px-2 py-1 text-xs text-slate-500 hover:text-rose-400 transition cursor-pointer">
          ✕
        </button>
      </div>
    `;
  }).join('');
}

export function selectFilter(filter) {
  state.activeFilter = filter;

  document.querySelectorAll('.nav-item').forEach(el => {
    el.className = 'nav-item w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 hover:bg-steam-card border border-transparent transition cursor-pointer';
  });

  const titleEl = document.getElementById('current-view-title');
  const subtitleEl = document.getElementById('current-view-subtitle');

  if (filter === 'all') {
    const el = document.getElementById('nav-all');
    if (el) el.className = 'nav-item w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium bg-sky-500/15 text-sky-400 border border-sky-500/30 transition cursor-pointer';
    if (titleEl) titleEl.textContent = 'Všechny hry';
    if (subtitleEl) subtitleEl.textContent = 'Kompletní přehled tvé naimportované knihovny';
  } else if (filter === 'platinum') {
    const el = document.getElementById('nav-platinum');
    if (el) el.className = 'nav-item w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 transition cursor-pointer';
    if (titleEl) titleEl.textContent = 'Vyplatinováno (100 %)';
    if (subtitleEl) subtitleEl.textContent = 'Hry se splněnými platinovými trofejemi';
  } else if (filter.startsWith('list:')) {
    const listId = filter.replace('list:', '');
    const list = state.customLists.find(l => l.id === listId);
    if (titleEl) titleEl.textContent = list ? list.name : 'Vlastní seznam';
    if (subtitleEl) subtitleEl.textContent = 'Hry zařazené do tohoto seznamu';
  }

  renderCustomListsNav();
  syncFilterToolbarUI();
  renderGames();
}

function updateListSummaryBanner(gamesToRender) {
  const banner = document.getElementById('list-summary-banner');
  if (!banner) return;

  const isCustomList = typeof state.activeFilter === 'string' && state.activeFilter.startsWith('list:');
  if (!isCustomList) {
    banner.classList.add('hidden');
    return;
  }

  banner.classList.remove('hidden');

  let totalHours = 0;
  let totalMissing = 0;
  let gamesWithEst = 0;

  gamesToRender.forEach(g => {
    if (g.is_platinum) return;
    const unl = Number(g.achievements_unlocked || 0);
    const tot = Number(g.achievements_total || 0);
    if (tot > unl) totalMissing += (tot - unl);

    const est = getEffectiveEstimate(g);
    if (est.status === 'ok' && Number.isFinite(est.hours)) {
      totalHours += est.hours;
      gamesWithEst++;
    }
  });

  document.getElementById('list-summary-subtitle').textContent =
    `Součet pro ${gamesToRender.length} zobrazených her (${gamesWithEst} s odhadem)`;
  document.getElementById('list-summary-hours').textContent =
    gamesWithEst > 0 ? `~${totalHours < 10 ? totalHours.toFixed(1) : Math.round(totalHours)} h` : '—';
  document.getElementById('list-summary-missing').textContent = String(totalMissing);
}

export function renderGames() {
  const grid = document.getElementById('games-grid');
  const emptyState = document.getElementById('empty-state');
  const search = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
  const sortSelect = document.getElementById('sort-select');
  const sort = sortSelect?.value || 'hours';

  setActiveViewFilters({ sort });

  let baseList = [...state.userGames];

  if (state.activeFilter === 'platinum') {
    baseList = baseList.filter(g => g.is_platinum);
  } else if (typeof state.activeFilter === 'string' && state.activeFilter.startsWith('list:')) {
    const listId = state.activeFilter.replace('list:', '');
    const appIdsInList = new Set(
      state.listItems.filter(i => i.list_id === listId).map(i => Number(i.app_id))
    );
    baseList = baseList.filter(g => appIdsInList.has(Number(g.app_id)));
  }

  const bucket = getViewBucketKey();
  const cfg = getActiveViewFilters();

  let list = [...baseList];

  if (bucket !== 'platinum') {
    if (cfg.platinumMode === 'hide_platinum') {
      list = list.filter(g => !g.is_platinum);
    } else if (cfg.platinumMode === 'only_platinum') {
      list = list.filter(g => g.is_platinum);
    }
  }

  if (cfg.progressMode === 'started') {
    list = list.filter(g => !g.is_platinum && getGameCompletionPercent(g) > 0);
  } else if (cfg.progressMode === 'near_done') {
    list = list.filter(g => !g.is_platinum && getGameCompletionPercent(g) >= 80);
  } else if (cfg.progressMode === 'unplayed') {
    list = list.filter(g => Number(g.playtime_hours || 0) === 0);
  }

  if (cfg.missingMax !== 'all') {
    const maxMissing = Number(cfg.missingMax);
    list = list.filter(g => !g.is_platinum && Number(g.achievements_total || 0) > 0 && getMissingAchievementsCount(g) <= maxMissing);
  }

  if (bucket !== 'platinum' && cfg.estimateMode !== 'all') {
    list = list.filter(g => {
      if (g.is_platinum) return false;
      const est = getEffectiveEstimate(g);
      if (cfg.estimateMode === 'has_estimate') return est.status === 'ok';
      if (cfg.estimateMode === 'no_estimate') return est.status !== 'ok';
      if (cfg.estimateMode === 'short_eta') return est.status === 'ok' && Number(est.hours) <= 10;
      if (cfg.estimateMode === 'custom') return est.source === 'custom';
      return true;
    });
  }

  if (search) {
    list = list.filter(g => (g.name || '').toLowerCase().includes(search));
  }

  list.sort((a, b) => {
    if (sort === 'name') return (a.name || '').localeCompare(b.name || '', 'cs');
    if (sort === 'platinum') return (b.is_platinum ? 1 : 0) - (a.is_platinum ? 1 : 0) || (Number(b.playtime_hours || 0) - Number(a.playtime_hours || 0));
    if (sort === 'rating') return (Number(b.rating || 0) - Number(a.rating || 0)) || (Number(b.playtime_hours || 0) - Number(a.playtime_hours || 0));
    if (sort === 'percent_desc') return getGameCompletionPercent(b) - getGameCompletionPercent(a) || (Number(b.achievements_total || 0) - Number(a.achievements_total || 0));
    if (sort === 'percent_asc') return getGameCompletionPercent(a) - getGameCompletionPercent(b) || (Number(a.playtime_hours || 0) - Number(b.playtime_hours || 0));
    if (sort === 'ach_total_desc') return Number(b.achievements_total || 0) - Number(a.achievements_total || 0);
    if (sort === 'closest_platinum') {
      const aMiss = a.is_platinum || Number(a.achievements_total || 0) === 0 ? Infinity : getMissingAchievementsCount(a);
      const bMiss = b.is_platinum || Number(b.achievements_total || 0) === 0 ? Infinity : getMissingAchievementsCount(b);
      return aMiss - bMiss || (Number(a.playtime_hours || 0) - Number(b.playtime_hours || 0));
    }
    if (sort === 'eta_asc') {
      const aEst = getEffectiveEstimate(a);
      const bEst = getEffectiveEstimate(b);
      const aVal = aEst.status === 'ok' ? Number(aEst.hours) : Infinity;
      const bVal = bEst.status === 'ok' ? Number(bEst.hours) : Infinity;
      return aVal - bVal;
    }
    if (sort === 'ratio_asc') {
      const aEst = getEffectiveEstimate(a);
      const bEst = getEffectiveEstimate(b);
      const aMiss = Math.max(1, getMissingAchievementsCount(a));
      const bMiss = Math.max(1, getMissingAchievementsCount(b));
      const aRat = aEst.status === 'ok' ? Number(aEst.hours) / aMiss : Infinity;
      const bRat = bEst.status === 'ok' ? Number(bEst.hours) / bMiss : Infinity;
      return aRat - bRat;
    }
    if (sort === 'last_ach_desc') {
      const aTime = a.last_achievement_at ? new Date(a.last_achievement_at).getTime() : 0;
      const bTime = b.last_achievement_at ? new Date(b.last_achievement_at).getTime() : 0;
      return bTime - aTime;
    }
    return Number(b.playtime_hours || 0) - Number(a.playtime_hours || 0);
  });

  const counterEl = document.getElementById('library-visible-counter');
  if (counterEl) {
    counterEl.textContent = `Zobrazeno ${list.length} z ${baseList.length}`;
  }

  updateListSummaryBanner(list);

  if (list.length === 0) {
    grid.innerHTML = '';
    const emptyTitle = emptyState.querySelector('h3');
    const emptyDesc = emptyState.querySelector('p');
    if (state.userGames.length > 0) {
      if (emptyTitle) emptyTitle.textContent = 'Žádné hry neodpovídají filtru';
      if (emptyDesc) emptyDesc.textContent = 'Zkus upravit vyhledávání nebo klikni na „Reset filtrů“.';
    } else {
      if (emptyTitle) emptyTitle.textContent = 'Zatím tu nejsou žádné hry';
      if (emptyDesc) {
        emptyDesc.innerHTML = 'Vlož v horní liště odkaz na svůj veřejný Steam profil (např. <span class="text-slate-300 font-mono">https://steamcommunity.com/id/tvoje_jmeno</span>) a klikni na Načíst knihovnu.';
      }
    }
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');

  grid.innerHTML = list.map(game => {
    const safeAppId = Number(game.app_id) || 0;
    const headerImg = `https://cdn.akamai.steamstatic.com/steam/apps/${safeAppId}/header.jpg`;
    const unlocked = Number(game.achievements_unlocked || 0);
    const total = Number(game.achievements_total || 0);
    const pct = total > 0 ? Math.round((unlocked / total) * 100) : (game.is_platinum ? 100 : 0);
    const est = getEffectiveEstimate(game);

    const assignedLists = state.listItems
      .filter(i => Number(i.app_id) === safeAppId)
      .map(i => state.customLists.find(l => l.id === i.list_id))
      .filter(Boolean);

    const badgesHtml = assignedLists.map(l => `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-steam-bg border border-steam-border text-slate-200">
        <span class="w-1.5 h-1.5 rounded-full" style="background:${escapeHtml(l.color || '#38bdf8')}"></span>
        ${escapeHtml(l.name)}
      </span>
    `).join('');

    const estText = game.is_platinum
      ? '<span class="text-amber-300 font-semibold">100 % hotovo</span>'
      : (est.status === 'ok'
        ? `<span class="text-sky-400 font-semibold" title="${escapeHtml(est.rangeFound || est.aiSource || '')}">⏳ ${est.label} do 100 %</span>`
        : '<span class="text-slate-500">Odhad —</span>');

    return `
      <article class="bg-steam-surface border ${game.is_platinum ? 'platinum-glow' : 'border-steam-border'} rounded-2xl overflow-hidden flex flex-col hover:border-sky-400/50 transition shadow-lg">
        <div class="relative aspect-[460/215] bg-steam-bg cursor-pointer overflow-hidden" onclick="openGameDetailModal(${safeAppId})">
          <img src="${headerImg}" alt="${escapeHtml(game.name)}"
            data-game-name="${escapeHtml(game.name)}"
            onerror="handleImgError(this, ${safeAppId}, this.dataset.gameName || '', false)"
            class="w-full h-full object-cover hover:scale-105 transition-transform duration-300" />
          ${game.is_platinum ? '<span class="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-extrabold shadow">🏆 PLATINA</span>' : ''}
          ${game.rating ? `<span class="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-lg bg-black/75 text-amber-300 text-[11px] font-bold">★ ${game.rating}/10</span>` : ''}
        </div>

        <div class="p-4 flex-1 flex flex-col justify-between gap-3">
          <div>
            <div class="flex items-start justify-between gap-2">
              <h3 onclick="openGameDetailModal(${safeAppId})" class="font-bold text-sm text-white hover:text-sky-400 transition cursor-pointer line-clamp-1">
                ${escapeHtml(game.name)}
              </h3>
              <span class="text-xs font-mono text-slate-400 shrink-0">${Number(game.playtime_hours || 0)} h</span>
            </div>

            ${badgesHtml ? `<div class="flex flex-wrap gap-1 mt-2">${badgesHtml}</div>` : ''}

            <div class="mt-3">
              <div class="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                <span>${total > 0 ? `Achievementy: ${unlocked}/${total} (${pct} %)` : 'Bez achievementů'}</span>
                ${estText}
              </div>
              <div class="w-full h-1.5 bg-steam-bg rounded-full overflow-hidden border border-steam-border/60">
                <div class="h-full ${pct === 100 || game.is_platinum ? 'bg-amber-400' : 'bg-sky-400'}" style="width: ${pct}%"></div>
              </div>
            </div>

            ${game.note ? `<p class="mt-2.5 text-[11px] text-slate-400 line-clamp-2 bg-steam-bg/60 border border-steam-border/50 rounded-lg px-2.5 py-1.5">${escapeHtml(game.note)}</p>` : ''}
          </div>

          <div class="flex items-center justify-between gap-1.5 pt-2 border-t border-steam-border/70">
            <button onclick="togglePlatinum(${safeAppId})"
              class="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                game.is_platinum
                  ? 'bg-amber-400/20 text-amber-300 border-amber-400/40'
                  : 'bg-steam-bg text-slate-300 border-steam-border hover:border-amber-400/50'
              }">
              ${game.is_platinum ? '🏆 Platina' : 'Označit 100 %'}
            </button>

            <div class="flex items-center gap-1.5">
              <button onclick="openAssignModal(${safeAppId})" title="Zařadit do seznamů"
                class="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-steam-bg hover:bg-steam-hover text-slate-200 border border-steam-border cursor-pointer">
                + Seznam
              </button>
              <button onclick="openNoteModal(${safeAppId})" title="Hodnocení a poznámka"
                class="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-steam-bg hover:bg-steam-hover text-sky-400 border border-steam-border cursor-pointer">
                ✎
              </button>
            </div>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

export function cancelBulkEstimateRefresh() {
  if (bulkAbortController) {
    bulkAbortController.abort();
  }
}

async function runBulkEstimateRefresh(games, { statusElId, btnIds = [], labelDone }) {
  if (isBulkEstimating) return;

  const targets = (games || []).filter(g => g && !g.is_platinum && Number(g.app_id) > 0);
  if (targets.length === 0) {
    showToast('Všechny hry v tomto výběru už jsou vyplatinované.', 'info');
    return;
  }

  if (bulkProgressHideTimer) {
    clearTimeout(bulkProgressHideTimer);
    bulkProgressHideTimer = null;
  }

  isBulkEstimating = true;
  bulkAbortController = new AbortController();
  const signal = bulkAbortController.signal;
  const statusEl = statusElId ? document.getElementById(statusElId) : null;
  const buttons = btnIds.map(id => document.getElementById(id)).filter(Boolean);

  const progressWrap = document.getElementById('bulk-estimate-progress');
  const progressLabel = document.getElementById('bulk-estimate-label');
  const progressCount = document.getElementById('bulk-estimate-count');
  const progressBar = document.getElementById('bulk-estimate-bar');
  const progressRemaining = document.getElementById('bulk-estimate-remaining');
  const stopBtn = document.getElementById('bulk-estimate-stop-btn');

  if (progressWrap) progressWrap.classList.remove('hidden');
  if (stopBtn) {
    stopBtn.classList.remove('hidden');
    stopBtn.disabled = false;
  }

  buttons.forEach(btn => {
    btn.disabled = true;
    btn.dataset.origText = btn.textContent;
    btn.textContent = '↻ Přepočítávám...';
  });

  let updated = 0;
  let failed = 0;
  let processed = 0;
  const total = targets.length;

  const updateProgressUI = (done, currentName = '') => {
    const pct = Math.round((done / total) * 100);
    const remaining = Math.max(0, total - done);

    if (progressBar) progressBar.style.width = `${pct}%`;
    if (progressCount) progressCount.textContent = `${done} / ${total} (${pct} %)`;
    if (progressLabel) {
      progressLabel.textContent = currentName
        ? `Přepočítávám: ${currentName}`
        : `Hotovo: aktualizováno ${updated}` + (failed ? `, bez odhadu ${failed}` : '');
    }
    if (progressRemaining) {
      progressRemaining.textContent = remaining > 0
        ? `Zbývá: ${remaining} ${remaining === 1 ? 'hra' : (remaining >= 2 && remaining <= 4 ? 'hry' : 'her')}`
        : 'Všechny hry v tomto výběru byly zpracovány.';
    }
  };

  try {
    updateProgressUI(0, targets[0]?.name || '');

    for (let i = 0; i < total; i++) {
      if (signal.aborted) break;
      const game = targets[i];
      updateProgressUI(i, game.name);
      if (statusEl) {
        statusEl.textContent = `Přepočítávám ${i + 1}/${total}: ${game.name}`;
      }

      const hours = await fetchAiEstimateForGame(game.app_id, game.name, { force: true }).catch(() => null);
      processed = i + 1;
      if (hours) {
        updated++;
      } else {
        failed++;
      }

      updateProgressUI(processed, signal.aborted ? '' : (targets[i + 1]?.name || ''));
      renderGames();
      if (!signal.aborted && i + 1 < total) {
        await new Promise(resolve => setTimeout(resolve, 350));
      }
    }

    const abortedText = signal.aborted ? ' (zastaveno)' : '';
    if (statusEl) {
      statusEl.textContent = `Hotovo: ${updated}/${processed}${abortedText}` + (failed ? `, bez odhadu ${failed}` : '');
    }
    if (progressLabel && signal.aborted) {
      progressLabel.textContent = `Přepočet zastaven: ${updated}/${processed}`;
    }

    showToast(
      `${labelDone}${abortedText}: ${updated}/${processed}` + (failed ? `, bez odhadu ${failed}` : ''),
      updated > 0 ? 'success' : 'info'
    );
  } finally {
    isBulkEstimating = false;
    bulkAbortController = null;
    if (stopBtn) stopBtn.classList.add('hidden');
    buttons.forEach(btn => {
      btn.disabled = false;
      if (btn.dataset.origText) btn.textContent = btn.dataset.origText;
    });
    if (progressWrap) {
      bulkProgressHideTimer = setTimeout(() => {
        progressWrap.classList.add('hidden');
        bulkProgressHideTimer = null;
      }, 3500);
    }
  }
}

export async function handleRefreshAllEstimates() {
  await runBulkEstimateRefresh(state.userGames, {
    btnIds: ['refresh-all-estimates-btn'],
    labelDone: 'Odhady celé knihovny aktualizovány'
  });
}

export async function handleRefreshWishlistEstimates() {
  let games = state.userGames;
  if (typeof state.activeFilter === 'string' && state.activeFilter.startsWith('list:')) {
    const listId = state.activeFilter.replace('list:', '');
    const appIdsInList = new Set(
      state.listItems.filter(i => i.list_id === listId).map(i => Number(i.app_id))
    );
    games = state.userGames.filter(g => appIdsInList.has(Number(g.app_id)));
  }

  await runBulkEstimateRefresh(games, {
    statusElId: 'wishlist-refresh-status',
    btnIds: ['refresh-wishlist-btn'],
    labelDone: 'Odhady seznamu aktualizovány'
  });
}

export async function togglePlatinum(appId) {
  const session = await getActiveSession();
  if (!session?.user) return;

  const game = state.userGames.find(g => Number(g.app_id) === Number(appId));
  if (!game) return;

  const nextVal = !game.is_platinum;
  const { error } = await supabaseClient
    .from('user_games')
    .update({ is_platinum: nextVal })
    .eq('user_id', session.user.id)
    .eq('app_id', Number(appId));

  if (error) {
    showToast('Nepodařilo se změnit stav platiny: ' + error.message, 'error');
    return;
  }

  game.is_platinum = nextVal;
  updateStats();
  renderGames();
  renderAchievementsTable();
  showToast(nextVal ? `🏆 ${game.name} označeno jako vyplatinováno!` : `Platina u ${game.name} zrušena.`, 'success');
}

export function openNewListModal() {
  state.selectedColor = '#38bdf8';
  document.getElementById('new-list-name').value = '';
  document.getElementById('new-list-modal').classList.remove('hidden');
}

export function closeNewListModal() {
  document.getElementById('new-list-modal').classList.add('hidden');
}

export function selectListColor(color, btn) {
  state.selectedColor = color;
  document.querySelectorAll('.color-btn').forEach(b => b.classList.remove('ring-2', 'ring-white'));
  if (btn) btn.classList.add('ring-2', 'ring-white');
}

export async function handleCreateList(e) {
  e.preventDefault();
  const session = await getActiveSession();
  if (!session?.user) return;

  const name = document.getElementById('new-list-name').value.trim();
  if (!name) return;

  const { data, error } = await supabaseClient
    .from('custom_lists')
    .insert({ user_id: session.user.id, name, color: state.selectedColor })
    .select()
    .single();

  if (error) {
    showToast('Chyba při vytváření seznamu: ' + error.message, 'error');
    return;
  }

  state.customLists.push(data);
  closeNewListModal();
  renderCustomListsNav();
  selectFilter(`list:${data.id}`);
  showToast(`Seznam "${name}" vytvořen.`, 'success');
}

export async function deleteCustomList(listId) {
  const session = await getActiveSession();
  if (!session?.user) return;

  const { error } = await supabaseClient
    .from('custom_lists')
    .delete()
    .eq('id', listId)
    .eq('user_id', session.user.id);

  if (error) {
    showToast('Nepodařilo se smazat seznam.', 'error');
    return;
  }

  state.customLists = state.customLists.filter(l => l.id !== listId);
  state.listItems = state.listItems.filter(i => i.list_id !== listId);
  if (state.activeFilter === `list:${listId}`) {
    selectFilter('all');
  } else {
    renderCustomListsNav();
    renderGames();
  }
  showToast('Seznam smazán.', 'info');
}

export function openAssignModal(appId) {
  state.activeAssignAppId = Number(appId);
  const game = state.userGames.find(g => Number(g.app_id) === Number(appId));
  document.getElementById('assign-modal-title').textContent = game ? game.name : 'Zařadit do seznamů';

  const container = document.getElementById('assign-lists-container');
  if (state.customLists.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400">Nejprve vytvoř vlastní seznam přes „+ Nový“.</p>';
  } else {
    container.innerHTML = state.customLists.map(list => {
      const checked = state.listItems.some(i => i.list_id === list.id && Number(i.app_id) === Number(appId));
      return `
        <label class="flex items-center justify-between p-2.5 rounded-xl bg-steam-bg border border-steam-border cursor-pointer hover:border-sky-400/50">
          <span class="flex items-center gap-2.5 text-xs font-semibold text-white">
            <span class="w-2.5 h-2.5 rounded-full" style="background:${escapeHtml(list.color || '#38bdf8')}"></span>
            ${escapeHtml(list.name)}
          </span>
          <input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleGameInList('${list.id}', ${Number(appId)}, this.checked, this)"
            class="w-4 h-4 accent-sky-400 cursor-pointer" />
        </label>
      `;
    }).join('');
  }

  document.getElementById('assign-modal').classList.remove('hidden');
}

export function closeAssignModal() {
  document.getElementById('assign-modal').classList.add('hidden');
  state.activeAssignAppId = null;
}

export async function toggleGameInList(listId, appId, checked, checkboxEl = null) {
  const session = await getActiveSession();
  if (!session?.user) {
    if (checkboxEl) checkboxEl.checked = !checked;
    showToast('Přihlášení vypršelo. Přihlas se prosím znovu.', 'error');
    return;
  }

  const numericAppId = Number(appId);
  if (checked) {
    const { error } = await supabaseClient
      .from('list_items')
      .upsert({ list_id: listId, app_id: numericAppId }, { onConflict: 'list_id,app_id' });
    if (error) {
      if (checkboxEl) checkboxEl.checked = false;
      showToast('Chyba při přidávání hry do seznamu: ' + error.message, 'error');
      return;
    }
    if (!state.listItems.some(i => i.list_id === listId && Number(i.app_id) === numericAppId)) {
      state.listItems.push({ list_id: listId, app_id: numericAppId });
    }
  } else {
    const { error } = await supabaseClient
      .from('list_items')
      .delete()
      .eq('list_id', listId)
      .eq('app_id', numericAppId);
    if (error) {
      if (checkboxEl) checkboxEl.checked = true;
      showToast('Chyba při odebírání hry ze seznamu: ' + error.message, 'error');
      return;
    }
    state.listItems = state.listItems.filter(i => !(i.list_id === listId && Number(i.app_id) === numericAppId));
  }

  updateStats();
  renderGames();
}

export function openNoteModal(appId) {
  state.activeNoteAppId = Number(appId);
  const game = state.userGames.find(g => Number(g.app_id) === Number(appId));
  if (!game) return;

  document.getElementById('note-modal-title').textContent = game.name;
  document.getElementById('game-rating-input').value = game.rating ? String(game.rating) : '';
  document.getElementById('game-note-input').value = game.note || '';
  document.getElementById('note-modal').classList.remove('hidden');
}

export function closeNoteModal() {
  document.getElementById('note-modal').classList.add('hidden');
  state.activeNoteAppId = null;
}

export async function handleSaveGameNote(e) {
  e.preventDefault();
  const session = await getActiveSession();
  if (!session?.user || !state.activeNoteAppId) return;

  const ratingVal = document.getElementById('game-rating-input').value;
  const rating = ratingVal ? Number(ratingVal) : null;
  const note = document.getElementById('game-note-input').value.trim();

  const { error } = await supabaseClient
    .from('user_games')
    .update({ rating, note })
    .eq('user_id', session.user.id)
    .eq('app_id', state.activeNoteAppId);

  if (error) {
    showToast('Chyba při ukládání poznámky: ' + error.message, 'error');
    return;
  }

  const game = state.userGames.find(g => Number(g.app_id) === Number(state.activeNoteAppId));
  if (game) {
    game.rating = rating;
    game.note = note;
  }

  closeNoteModal();
  renderGames();
  showToast('Hodnocení a poznámka uloženy.', 'success');
}

window.handleSteamImport = handleSteamImport;
window.loadUserData = loadUserData;
window.handleRefreshAllEstimates = handleRefreshAllEstimates;
window.handleRefreshWishlistEstimates = handleRefreshWishlistEstimates;
window.cancelBulkEstimateRefresh = cancelBulkEstimateRefresh;
window.setPlatinumFilterMode = setPlatinumFilterMode;
window.setProgressFilterMode = setProgressFilterMode;
window.setEstimateFilterMode = setEstimateFilterMode;
window.setMissingPreset = setMissingPreset;
window.resetLibraryFilters = resetLibraryFilters;
