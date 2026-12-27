import { supabaseClient, state, escapeHtml, showToast, estimateRemainingHours, loadAiEstimates, fetchAiEstimateForGame, prefetchAiEstimates } from './state.js';
import { renderAchievementsTable } from './achievements.js';

let activeDetailAppId = null;
let activeDetailAchievements = [];
let isBulkRefreshingEstimates = false;
let cancelBulkRefreshRequested = false;

function getSteamIdStorageKey() {
  return state.currentUser ? `steam_id_${state.currentUser.id}` : 'steam_id_guest';
}

function getStoredSteamId() {
  const fromState = state.steamId || state.currentUser?.user_metadata?.steam_id;
  if (fromState) return String(fromState);
  return localStorage.getItem(getSteamIdStorageKey()) || '';
}

function getCustomHoursKey(appId, userId = state.currentUser?.id) {
  const uid = userId || 'guest';
  return `tc_custom_hours_${uid}_${appId}`;
}

export function getCustomPlatinumHours(appId, userId = state.currentUser?.id) {
  const raw = localStorage.getItem(getCustomHoursKey(appId, userId));
  if (raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function setCustomPlatinumHours(appId, hours) {
  const key = getCustomHoursKey(appId);
  if (!hours || !Number.isFinite(hours) || hours <= 0) {
    localStorage.removeItem(key);
  } else {
    localStorage.setItem(key, String(hours));
  }
}

export function getEffectiveEstimate(game, userId = state.currentUser?.id) {
  const customTotal = getCustomPlatinumHours(game.app_id, userId);
  if (customTotal !== null) {
    const played = Number(game.playtime_hours || 0);
    const remaining = Math.max(0.5, customTotal - played);
    return {
      status: 'ok',
      source: 'custom',
      totalCustom: customTotal,
      hours: remaining,
      label: `~${remaining < 10 ? remaining.toFixed(1) : Math.round(remaining)} h`
    };
  }
  return estimateRemainingHours(game);
}

export async function refreshAiEstimateForGame(appId, gameName, options = {}) {
  const silent = Boolean(options?.silent);
  if (!appId || !gameName) return null;
  const hours = await fetchAiEstimateForGame(appId, gameName, { force: true });
  if (hours) {
    setCustomPlatinumHours(appId, null);
    if (activeDetailAppId === appId) {
      const input = document.getElementById('detail-custom-hours-input');
      if (input) input.value = '';
    }
    renderGames();
    if (!silent) {
      const meta = state.aiEstimateMeta?.[Number(appId)];
      const sourceInfo = meta?.rangeFound ? ` (${meta.rangeFound}, ${meta.source || 'AI'})` : '';
      showToast(`AI odhad${sourceInfo}: ~${hours} h celkem`, 'success');
    }
    return hours;
  }
  if (!silent) {
    showToast(`AI odhad pro ${gameName} se nepodařilo získat.`, 'error');
  }
  return null;
}

function getCurrentCustomListGames() {
  const isCustomList = state.activeFilter !== 'all' && state.activeFilter !== 'platinum';
  if (!isCustomList) return [];
  const allowedAppIds = new Set(
    state.listItems
      .filter(i => i.list_id === state.activeFilter)
      .map(i => Number(i.app_id))
  );
  return state.userGames.filter(g => allowedAppIds.has(Number(g.app_id)));
}

function ensureListRefreshControls() {
  const banner = document.getElementById('list-summary-banner');
  if (!banner) return null;

  let controls = document.getElementById('list-refresh-controls');
  if (!controls) {
    controls = document.createElement('div');
    controls.id = 'list-refresh-controls';
    controls.className = 'flex flex-col items-end gap-1.5 ml-auto';
    controls.innerHTML = `
      <button type="button" id="refresh-all-estimates-btn" onclick="refreshAllWishlistEstimates()"
        class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap">
        <span>↻</span>
        <span id="refresh-all-estimates-label">Obnovit vše</span>
      </button>
      <span id="refresh-all-estimates-progress" class="text-[11px] text-slate-400 hidden"></span>
    `;
    banner.appendChild(controls);
  }

  return {
    btn: document.getElementById('refresh-all-estimates-btn'),
    label: document.getElementById('refresh-all-estimates-label'),
    progress: document.getElementById('refresh-all-estimates-progress')
  };
}

function syncListRefreshButton(current = 0, total = 0, gameName = '') {
  const ui = ensureListRefreshControls();
  if (!ui) return;

  if (isBulkRefreshingEstimates) {
    ui.btn.className = 'px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap';
    ui.label.textContent = cancelBulkRefreshRequested ? 'Zastavuji...' : 'Zastavit';
    ui.progress.classList.remove('hidden');
    ui.progress.textContent = `Obnovuji ${current}/${total}${gameName ? `: ${gameName}` : ''}`;
  } else {
    ui.btn.className = 'px-3.5 py-2 rounded-xl text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap';
    ui.label.textContent = 'Obnovit vše';
    if (!total) {
      ui.progress.classList.add('hidden');
      ui.progress.textContent = '';
    }
  }
}

export async function refreshAllWishlistEstimates() {
  if (isBulkRefreshingEstimates) {
    cancelBulkRefreshRequested = true;
    syncListRefreshButton();
    return;
  }

  const games = getCurrentCustomListGames();
  if (games.length === 0) {
    showToast('V tomto seznamu nejsou žádné hry.', 'info');
    return;
  }

  isBulkRefreshingEstimates = true;
  cancelBulkRefreshRequested = false;

  let updated = 0;
  let failed = 0;
  let processed = 0;

  const ui = ensureListRefreshControls();
  syncListRefreshButton(0, games.length, games[0].name);

  try {
    for (const game of games) {
      if (cancelBulkRefreshRequested) break;
      syncListRefreshButton(processed, games.length, game.name);

      const hours = await refreshAiEstimateForGame(game.app_id, game.name, { silent: true });
      processed += 1;

      if (hours) {
        updated += 1;
      } else {
        failed += 1;
      }

      syncListRefreshButton(processed, games.length, game.name);

      if (!cancelBulkRefreshRequested && processed < games.length) {
        await new Promise(resolve => setTimeout(resolve, 450));
      }
    }

    const summaryText = cancelBulkRefreshRequested
      ? `Přerušeno (${processed}/${games.length}): aktualizováno ${updated}, bez odhadu ${failed}`
      : `Hotovo: aktualizováno ${updated}/${games.length}` + (failed > 0 ? `, bez odhadu ${failed}` : '');

    if (ui?.progress) {
      ui.progress.classList.remove('hidden');
      ui.progress.textContent = summaryText;
    }
    showToast(summaryText, updated > 0 ? 'success' : 'info');
  } finally {
    isBulkRefreshingEstimates = false;
    cancelBulkRefreshRequested = false;
    syncListRefreshButton(processed, games.length, '');
  }
}

function ensureDetailAiButton() {
  const customInput = document.getElementById('detail-custom-hours-input');
  const saveBtn = customInput?.parentElement?.querySelector('button[onclick="handleSaveDetailCustomHours()"]');
  if (!customInput || !saveBtn) return;
  if (document.getElementById('detail-ai-refresh-btn')) return;

  const aiBtn = document.createElement('button');
  aiBtn.id = 'detail-ai-refresh-btn';
  aiBtn.type = 'button';
  aiBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 transition cursor-pointer whitespace-nowrap';
  aiBtn.textContent = '🤖 Přepočítat AI';
  aiBtn.onclick = async () => {
    const game = state.userGames.find(g => g.app_id === activeDetailAppId);
    if (!game) return;
    aiBtn.disabled = true;
    const prevText = aiBtn.textContent;
    aiBtn.textContent = '🤖 Zjišťuji...';
    try {
      await refreshAiEstimateForGame(game.app_id, game.name);
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = prevText;
    }
  };

  saveBtn.insertAdjacentElement('afterend', aiBtn);
}

function buildGoogleGuideUrl(gameName, achName) {
  const q = `${gameName} "${achName}" achievement guide`;
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

function buildGoogleAiGuideUrl(gameName, achName) {
  const q = `${gameName} ${achName} achievement guide walkthrough tips`;
  return `https://www.google.com/search?udm=50&q=${encodeURIComponent(q)}`;
}

function formatDateCs(isoOrTs) {
  if (!isoOrTs) return '';
  const d = typeof isoOrTs === 'number' ? new Date(isoOrTs * 1000) : new Date(isoOrTs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('cs-CZ', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export async function loadUserData() {
  if (!state.currentUser) return;
  document.getElementById('loading-state').classList.remove('hidden');
  document.getElementById('games-grid').classList.add('hidden');
  document.getElementById('empty-state').classList.add('hidden');

  try {
    const [gamesRes, listsRes, itemsRes] = await Promise.all([
      supabaseClient.from('user_games').select('*').eq('user_id', state.currentUser.id).order('playtime_hours', { ascending: false }),
      supabaseClient.from('custom_lists').select('*').eq('user_id', state.currentUser.id).order('created_at', { ascending: true }),
      supabaseClient.from('list_items').select('list_id, app_id').eq('user_id', state.currentUser.id)
    ]);

    if (gamesRes.error) throw gamesRes.error;
    if (listsRes.error) throw listsRes.error;
    if (itemsRes.error) throw itemsRes.error;

    state.userGames = gamesRes.data || [];
    state.customLists = listsRes.data || [];
    state.listItems = itemsRes.data || [];

    renderSidebarLists();
    updateCounters();
    await loadAiEstimates();
    renderGames();
    renderAchievementsTable();
  } catch (err) {
    showToast('Nepodařilo se načíst data z databáze: ' + err.message, 'error');
  } finally {
    document.getElementById('loading-state').classList.add('hidden');
  }
}

export async function handleSteamImport(e) {
  e.preventDefault();
  const inputDesktop = document.getElementById('steam-url-input').value.trim();
  const inputMobile = document.getElementById('steam-url-input-mobile').value.trim();
  const profileUrl = inputDesktop || inputMobile;

  if (!profileUrl) {
    showToast('Zadej prosím odkaz na svůj Steam profil.', 'error');
    return;
  }

  if (state.currentUser) {
    localStorage.setItem(`steam_url_${state.currentUser.id}`, profileUrl);
  }

  const btn = document.getElementById('import-btn');
  const originalText = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Stahuji seznam her...';

  try {
    const response = await fetch('/api/steam-library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileUrl })
    });

    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || 'Chyba při stahování knihovny.');
    }

    if (result.steamId) {
      state.steamId = String(result.steamId);
      localStorage.setItem(getSteamIdStorageKey(), String(result.steamId));
    }

    const existingMap = new Map(state.userGames.map(g => [g.app_id, g]));

    const baseRows = result.games.map(g => {
      const prev = existingMap.get(g.app_id);
      return {
        user_id: state.currentUser.id,
        app_id: g.app_id,
        name: g.name,
        playtime_hours: g.playtime_hours,
        achievements_unlocked: prev ? prev.achievements_unlocked : 0,
        achievements_total: prev ? prev.achievements_total : 0,
        last_achievement_at: prev ? prev.last_achievement_at || null : null,
        is_platinum: prev ? prev.is_platinum : false,
        rating: prev ? prev.rating : null,
        note: prev ? prev.note : ''
      };
    });

    const { error: upsertError } = await supabaseClient
      .from('user_games')
      .upsert(baseRows, { onConflict: 'user_id,app_id' });

    if (upsertError) throw upsertError;

    const hasAnyPlaytime = baseRows.some(g => Number(g.playtime_hours) > 0);
    const playedGames = hasAnyPlaytime
      ? baseRows.filter(g => Number(g.playtime_hours) > 0)
      : baseRows.slice(0, 70);
    const batchSize = 35;

    for (let i = 0; i < playedGames.length; i += batchSize) {
      const batch = playedGames.slice(i, i + batchSize);
      const processed = Math.min(i + batchSize, playedGames.length);
      btn.textContent = `Achievementy (${processed}/${playedGames.length})...`;

      const achRes = await fetch('/api/steam-achievements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          steamId: result.steamId,
          appIds: batch.map(g => g.app_id)
        })
      });

      if (achRes.ok) {
        const achData = await achRes.json();
        const updates = (achData.results || []).map(r => {
          const orig = batch.find(g => g.app_id === r.app_id);
          const isAutoPlatinum = r.achievements_total > 0 && r.achievements_unlocked === r.achievements_total;
          return {
            user_id: state.currentUser.id,
            app_id: r.app_id,
            name: orig.name,
            playtime_hours: orig.playtime_hours,
            achievements_unlocked: r.achievements_unlocked,
            achievements_total: r.achievements_total,
            last_achievement_at: r.last_achievement_at || orig.last_achievement_at || null,
            is_platinum: orig.is_platinum || isAutoPlatinum,
            rating: orig.rating,
            note: orig.note
          };
        });

        if (updates.length > 0) {
          await supabaseClient
            .from('user_games')
            .upsert(updates, { onConflict: 'user_id,app_id' });
        }
      }
    }

    showToast(`Hotovo! Synchronizováno ${result.totalCount} her a všechny achievementy.`, 'success');
    await loadUserData();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

export async function openGameDetailModal(appId) {
  const game = state.userGames.find(g => g.app_id === appId);
  if (!game) return;

  activeDetailAppId = appId;
  activeDetailAchievements = [];

  const modal = document.getElementById('game-detail-modal');
  const headerImg = `https://cdn.akamai.steamstatic.com/steam/apps/${game.app_id}/header.jpg`;

  ensureDetailAiButton();

  document.getElementById('detail-banner-img').src = headerImg;
  document.getElementById('detail-title').textContent = game.name;
  document.getElementById('detail-appid').textContent = `AppID: ${game.app_id}`;
  document.getElementById('detail-steam-link').href = `https://store.steampowered.com/app/${game.app_id}`;
  document.getElementById('detail-custom-hours-input').value = getCustomPlatinumHours(game.app_id) ?? '';

  syncDetailHeaderStats(game);
  modal.classList.remove('hidden');

  await refreshGameAchievements(appId, { silent: true });
}

function syncDetailHeaderStats(game) {
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  const pct = total > 0 ? Math.round((unlocked / total) * 100) : (game.is_platinum ? 100 : 0);
  const lastDate = formatDateCs(game.last_achievement_at);
  const remainingEl = document.getElementById('detail-remaining-hours');
if (remainingEl) {
  if (game.is_platinum) {
    remainingEl.textContent = '0 h (Hotovo)';
  } else {
    const est = getEffectiveEstimate(game);
    remainingEl.textContent = est?.status === 'ok' && est.label ? est.label : '—';
  }
}

  document.getElementById('detail-playtime').textContent = `${game.playtime_hours} hod.`;
  document.getElementById('detail-ach-count').textContent = total > 0 ? `${unlocked} / ${total}` : 'Bez ach.';
  document.getElementById('detail-progress-pct').textContent = `${pct} %`;
  document.getElementById('detail-progress-bar').style.width = `${pct}%`;
  document.getElementById('detail-progress-bar').className =
    `h-full transition-all ${pct === 100 ? 'bg-amber-400' : 'bg-sky-400'}`;
  document.getElementById('detail-last-ach').textContent = lastDate ? `Poslední: ${lastDate}` : '';

  const platBtn = document.getElementById('detail-platinum-btn');
  platBtn.className = `px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
    game.is_platinum
      ? 'bg-amber-400 text-slate-950 border-amber-300'
      : 'bg-steam-bg text-slate-200 border-steam-border hover:border-amber-400/60'
  }`;
  platBtn.textContent = game.is_platinum ? '🏆 100 % Vyplatinováno' : '🏆 Označit 100 %';
}

export function closeGameDetailModal() {
  document.getElementById('game-detail-modal').classList.add('hidden');
  activeDetailAppId = null;
  activeDetailAchievements = [];
}

export function handleSaveDetailCustomHours() {
  if (!activeDetailAppId) return;
  const val = document.getElementById('detail-custom-hours-input').value.trim();
  const parsed = val === '' ? null : Number(val);

  if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
    showToast('Zadej kladný počet hodin.', 'error');
    return;
  }

  setCustomPlatinumHours(activeDetailAppId, parsed);
  renderGames();
  showToast(parsed ? `Vlastní odhad nastaven na ${parsed} h.` : 'Vlastní odhad zrušen.', 'success');
}

export async function refreshGameAchievements(appId = activeDetailAppId, options = {}) {
  if (!appId) return;
  const game = state.userGames.find(g => g.app_id === appId);
  if (!game) return;

  const steamId = getStoredSteamId();
  const refreshBtn = document.getElementById('detail-refresh-ach-btn');
  const listEl = document.getElementById('detail-achievements-list');

  if (!steamId) {
    listEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-400 bg-steam-bg border border-steam-border rounded-xl">
      Chybí uložené SteamID. Nejdříve klikni nahoře na <strong>Načíst knihovnu</strong>.
    </div>`;
    return;
  }

  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = '↻ Obnovuji...';
  }
  if (!options.silent) {
    listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Stahuji achievementy ze Steamu...</div>`;
  }

  try {
    const res = await fetch('/api/steam-game-achievements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ steamId, appId })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nepodařilo se načíst achievementy.');

    activeDetailAchievements = Array.isArray(data.achievements) ? data.achievements : [];

    const total = Number(data.achievements_total ?? game.achievements_total ?? 0);
    const unlocked = Number(data.achievements_unlocked ?? game.achievements_unlocked ?? 0);
    const lastAch = data.last_achievement_at || game.last_achievement_at || null;
    const isAutoPlatinum = total > 0 && unlocked === total;

    game.achievements_total = total;
    game.achievements_unlocked = unlocked;
    game.last_achievement_at = lastAch;
    if (isAutoPlatinum) game.is_platinum = true;

    if (state.currentUser) {
      await supabaseClient
        .from('user_games')
        .update({
          achievements_total: total,
          achievements_unlocked: unlocked,
          last_achievement_at: lastAch,
          is_platinum: game.is_platinum
        })
        .eq('user_id', state.currentUser.id)
        .eq('app_id', appId);
    }

    syncDetailHeaderStats(game);
    updateCounters();
    renderGames();
    renderAchievementsTable();
    renderDetailAchievementsList(game.name);

    if (!options.silent) {
      showToast(`Achievementy pro ${game.name} aktualizovány (${unlocked}/${total}).`, 'success');
    }
  } catch (err) {
    listEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl">
      ${escapeHtml(err.message)}
    </div>`;
    if (!options.silent) showToast(err.message, 'error');
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '↻ Obnovit achievementy';
    }
  }
}

function renderDetailAchievementsList(gameName) {
  const listEl = document.getElementById('detail-achievements-list');
  const filterVal = document.getElementById('detail-ach-filter')?.value || 'all';
  const searchVal = (document.getElementById('detail-ach-search')?.value || '').toLowerCase().trim();

  let items = [...activeDetailAchievements];
  if (filterVal === 'unlocked') items = items.filter(a => a.unlocked);
  if (filterVal === 'locked') items = items.filter(a => !a.unlocked);
  if (searchVal) {
    items = items.filter(a =>
      a.name.toLowerCase().includes(searchVal) ||
      (a.description || '').toLowerCase().includes(searchVal)
    );
  }

  if (items.length === 0) {
    listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400 bg-steam-bg border border-steam-border rounded-xl">
      Žádné achievementy neodpovídají filtru.
    </div>`;
    return;
  }

  const unlockedItems = items.filter(a => a.unlocked);
  const lockedItems = items.filter(a => !a.unlocked);

  const renderCard = (ach) => {
    const iconHtml = ach.icon
      ? `<img src="${escapeHtml(ach.icon)}" alt="" class="w-11 h-11 rounded-lg object-cover bg-steam-surface border border-steam-border shrink-0 ${ach.unlocked ? '' : 'grayscale opacity-70'}" />`
      : `<div class="w-11 h-11 rounded-lg bg-steam-surface border border-steam-border flex items-center justify-center text-lg shrink-0">${ach.unlocked ? '🏆' : '🔒'}</div>`;

    const guideActions = !ach.unlocked
      ? `<div class="flex flex-wrap items-center gap-1.5 shrink-0">
          <a href="${buildGoogleGuideUrl(gameName, ach.name)}" target="_blank" rel="noopener"
            class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 transition">
            Google Guide ↗
          </a>
          <a href="${buildGoogleAiGuideUrl(gameName, ach.name)}" target="_blank" rel="noopener"
            class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/25 transition">
            AI Guide ↗
          </a>
        </div>`
      : `<span class="text-[11px] text-emerald-400 font-medium shrink-0">✓ ${formatDateCs(ach.unlocked_at) || 'Splněno'}</span>`;

    return `
      <div class="flex items-start justify-between gap-3 p-3 rounded-xl border ${
        ach.unlocked
          ? 'bg-emerald-950/20 border-emerald-500/30'
          : 'bg-steam-bg/90 border-steam-border/80'
      }">
        <div class="flex items-start gap-3 min-w-0">
          ${iconHtml}
          <div class="min-w-0">
            <div class="text-xs sm:text-sm font-semibold text-white flex items-center gap-1.5 flex-wrap">
              <span>${escapeHtml(ach.name)}</span>
              ${ach.hidden ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">Skrytý</span>' : ''}
            </div>
            <p class="text-xs text-slate-400 mt-0.5 break-words">
              ${escapeHtml(ach.description || (ach.unlocked ? 'Odemčený achievement.' : 'Popis není veřejně dostupný.'))}
            </p>
          </div>
        </div>
        ${guideActions}
      </div>
    `;
  };

  let html = '';
  if (unlockedItems.length > 0) {
    html += `<div class="space-y-2">
      <div class="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Splněné (${unlockedItems.length})</div>
      ${unlockedItems.map(renderCard).join('')}
    </div>`;
  }
  if (lockedItems.length > 0) {
    html += `<div class="space-y-2 mt-4">
      <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Nesplněné (${lockedItems.length})</div>
      ${lockedItems.map(renderCard).join('')}
    </div>`;
  }

  listEl.innerHTML = html;
}

export function filterDetailAchievements() {
  const game = state.userGames.find(g => g.app_id === activeDetailAppId);
  renderDetailAchievementsList(game?.name || '');
}

export async function togglePlatinum(appId, event) {
  if (event) event.stopPropagation();
  const game = state.userGames.find(g => g.app_id === appId);
  if (!game) return;

  const newState = !game.is_platinum;
  game.is_platinum = newState;
  updateCounters();
  renderGames();
  renderAchievementsTable();
  if (activeDetailAppId === appId) syncDetailHeaderStats(game);

  const { error } = await supabaseClient
    .from('user_games')
    .update({ is_platinum: newState })
    .eq('user_id', state.currentUser.id)
    .eq('app_id', appId);

  if (error) {
    game.is_platinum = !newState;
    updateCounters();
    renderGames();
    renderAchievementsTable();
    if (activeDetailAppId === appId) syncDetailHeaderStats(game);
    showToast('Chyba při ukládání změny.', 'error');
  } else {
    showToast(newState ? `🏆 ${game.name} označeno jako Vyplatinováno!` : `Odebráno z vyplatinovaných.`, 'success');
  }
}

export function openNoteModal(appId, event) {
  if (event) event.stopPropagation();
  state.activeNoteAppId = appId;
  const game = state.userGames.find(g => g.app_id === appId);
  if (!game) return;

  document.getElementById('note-modal-title').textContent = game.name;
  document.getElementById('game-rating-input').value = game.rating || '';
  document.getElementById('game-note-input').value = game.note || '';
  document.getElementById('note-modal').classList.remove('hidden');
}

export function closeNoteModal() {
  document.getElementById('note-modal').classList.add('hidden');
  state.activeNoteAppId = null;
}

export async function handleSaveGameNote(e) {
  e.preventDefault();
  if (!state.activeNoteAppId || !state.currentUser) return;

  const ratingVal = document.getElementById('game-rating-input').value;
  const rating = ratingVal ? Number(ratingVal) : null;
  const note = document.getElementById('game-note-input').value.trim();

  const { error } = await supabaseClient
    .from('user_games')
    .update({ rating, note })
    .eq('user_id', state.currentUser.id)
    .eq('app_id', state.activeNoteAppId);

  if (error) {
    showToast('Chyba při ukládání poznámky.', 'error');
    return;
  }

  const game = state.userGames.find(g => g.app_id === state.activeNoteAppId);
  if (game) {
    game.rating = rating;
    game.note = note;
  }

  closeNoteModal();
  renderGames();
  showToast('Hodnocení a poznámka uloženy.', 'success');
}

export function openNewListModal() {
  document.getElementById('new-list-name').value = '';
  document.getElementById('new-list-modal').classList.remove('hidden');
}

export function closeNewListModal() {
  document.getElementById('new-list-modal').classList.add('hidden');
}

export function selectListColor(color, btnEl) {
  state.selectedColor = color;
  document.querySelectorAll('.color-btn').forEach(b => b.classList.remove('ring-2', 'ring-white'));
  btnEl.classList.add('ring-2', 'ring-white');
}

export async function handleCreateList(e) {
  e.preventDefault();
  const name = document.getElementById('new-list-name').value.trim();
  if (!name) return;

  const { data, error } = await supabaseClient
    .from('custom_lists')
    .insert({
      user_id: state.currentUser.id,
      name,
      color: state.selectedColor,
      is_system: false
    })
    .select()
    .single();

  if (error) {
    showToast('Nepodařilo se vytvořit seznam.', 'error');
    return;
  }

  state.customLists.push(data);
  closeNewListModal();
  renderSidebarLists();
  showToast(`Seznam "${name}" byl vytvořen.`, 'success');
}

export async function deleteCustomList(listId, event) {
  event.stopPropagation();
  const { error } = await supabaseClient
    .from('custom_lists')
    .delete()
    .eq('id', listId)
    .eq('user_id', state.currentUser.id);

  if (error) {
    showToast('Chyba při mazání seznamu.', 'error');
    return;
  }

  state.customLists = state.customLists.filter(l => l.id !== listId);
  state.listItems = state.listItems.filter(i => i.list_id !== listId);
  if (state.activeFilter === listId) state.activeFilter = 'all';
  renderSidebarLists();
  renderGames();
  showToast('Seznam byl smazán.', 'info');
}

export function openAssignModal(appId, event) {
  if (event) event.stopPropagation();
  state.activeAssignAppId = appId;
  const game = state.userGames.find(g => g.app_id === appId);
  document.getElementById('assign-modal-title').textContent = game ? game.name : 'Zařadit hru';

  const container = document.getElementById('assign-lists-container');
  container.innerHTML = '';

  if (state.customLists.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400">Zatím nemáš žádné seznamy. Vytvoř si první v levém panelu.</p>';
  } else {
    state.customLists.forEach(list => {
      const isChecked = state.listItems.some(item => item.list_id === list.id && item.app_id === appId);
      const row = document.createElement('label');
      row.className = 'flex items-center justify-between p-3 rounded-xl bg-steam-bg border border-steam-border hover:border-slate-600 cursor-pointer transition';
      row.innerHTML = `
        <div class="flex items-center gap-2.5">
          <span class="w-3 h-3 rounded-full" style="background-color: ${list.color}"></span>
          <span class="text-sm font-medium text-white">${escapeHtml(list.name)}</span>
        </div>
        <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleGameInList('${list.id}', ${appId}, this.checked)"
          class="w-4 h-4 rounded accent-sky-500 cursor-pointer" />
      `;
      container.appendChild(row);
    });
  }

  document.getElementById('assign-modal').classList.remove('hidden');
}

export function closeAssignModal() {
  document.getElementById('assign-modal').classList.add('hidden');
  state.activeAssignAppId = null;
  renderSidebarLists();
  renderGames();
}

export async function toggleGameInList(listId, appId, isAdding) {
  if (isAdding) {
    state.listItems.push({ list_id: listId, app_id: appId });
    const { error } = await supabaseClient
      .from('list_items')
      .insert({ user_id: state.currentUser.id, list_id: listId, app_id: appId });

    if (error) {
      showToast('Chyba při ukládání do seznamu.', 'error');
      return;
    }

    const gameObj = state.userGames.find(g => g.app_id === appId);
    if (gameObj && !state.aiEstimates?.[appId]) {
      showToast(`Počítám AI odhad pro ${gameObj.name}...`, 'info');
      fetchAiEstimateForGame(appId, gameObj.name)
        .then(hours => {
          if (hours) {
            showToast(`AI odhad pro ${gameObj.name}: ~${hours} h celkem`, 'success');
            renderGames();
          }
        })
        .catch(() => {});
    }
  } else {
    state.listItems = state.listItems.filter(i => !(i.list_id === listId && i.app_id === appId));
    const { error } = await supabaseClient
      .from('list_items')
      .delete()
      .eq('user_id', state.currentUser.id)
      .eq('list_id', listId)
      .eq('app_id', appId);
    if (error) showToast('Chyba při odebírání ze seznamu.', 'error');
  }
}

export function selectFilter(filterId) {
  state.activeFilter = filterId;
  renderSidebarLists();
  renderGames();
}

export function updateCounters() {
  const total = state.userGames.length;
  const platinums = state.userGames.filter(g => g.is_platinum).length;

  document.getElementById('stat-total-games').textContent = total;
  document.getElementById('stat-platinum-games').textContent = platinums;
  document.getElementById('count-all').textContent = total;
  document.getElementById('count-platinum').textContent = platinums;
}

export function renderSidebarLists() {
  const navAll = document.getElementById('nav-all');
  const navPlat = document.getElementById('nav-platinum');
  const activeClasses = 'bg-sky-500/15 text-sky-400 border-sky-500/30';
  const inactiveClasses = 'text-slate-300 hover:bg-steam-card border-transparent';

  navAll.className = `nav-item w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium border transition cursor-pointer ${state.activeFilter === 'all' ? activeClasses : inactiveClasses}`;
  navPlat.className = `nav-item w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium border transition cursor-pointer ${state.activeFilter === 'platinum' ? activeClasses : inactiveClasses}`;

  const container = document.getElementById('custom-lists-nav');
  container.innerHTML = '';

  state.customLists.forEach(list => {
    const count = state.listItems.filter(i => i.list_id === list.id).length;
    const isActive = state.activeFilter === list.id;

    const btn = document.createElement('button');
    btn.onclick = () => selectFilter(list.id);
    btn.className = `group w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm font-medium border transition cursor-pointer ${isActive ? activeClasses : inactiveClasses}`;
    btn.innerHTML = `
      <span class="flex items-center gap-2.5 truncate">
        <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color: ${list.color}"></span>
        <span class="truncate">${escapeHtml(list.name)}</span>
      </span>
      <div class="flex items-center gap-1.5">
        <span class="text-xs px-2 py-0.5 rounded-full bg-steam-bg text-slate-400">${count}</span>
        ${!list.is_system ? `<span onclick="deleteCustomList('${list.id}', event)" title="Smazat seznam" class="hidden group-hover:inline text-slate-500 hover:text-rose-400 text-xs px-1">✕</span>` : ''}
      </div>
    `;
    container.appendChild(btn);
  });
}

export function renderGames() {
  const grid = document.getElementById('games-grid');
  const emptyState = document.getElementById('empty-state');
  const searchQuery = document.getElementById('search-input').value.toLowerCase().trim();
  const sortBy = document.getElementById('sort-select').value;

  const titleEl = document.getElementById('current-view-title');
  const subEl = document.getElementById('current-view-subtitle');

  let filtered = [...state.userGames];

  if (state.activeFilter === 'all') {
    titleEl.textContent = 'Všechny hry';
    subEl.textContent = 'Kompletní přehled tvé naimportované Steam knihovny';
  } else if (state.activeFilter === 'platinum') {
    titleEl.textContent = '🏆 Vyplatinováno (100 %)';
    subEl.textContent = 'Hry, které jsi pokořil na maximum';
    filtered = filtered.filter(g => g.is_platinum);
  } else {
    const list = state.customLists.find(l => l.id === state.activeFilter);
    titleEl.textContent = list ? list.name : 'Seznam her';
    subEl.textContent = 'Hry přiřazené do tohoto vlastního seznamu';
    const allowedAppIds = new Set(state.listItems.filter(i => i.list_id === state.activeFilter).map(i => i.app_id));
    filtered = filtered.filter(g => allowedAppIds.has(g.app_id));
  }

  if (searchQuery) {
    filtered = filtered.filter(g => g.name.toLowerCase().includes(searchQuery));
  }

  if (sortBy === 'hours') {
    filtered.sort((a, b) => Number(b.playtime_hours) - Number(a.playtime_hours));
  } else if (sortBy === 'name') {
    filtered.sort((a, b) => a.name.localeCompare(b.name, 'cs'));
  } else if (sortBy === 'platinum') {
    filtered.sort((a, b) => (b.is_platinum === a.is_platinum ? 0 : b.is_platinum ? 1 : -1));
  } else if (sortBy === 'rating') {
    filtered.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
  }

  const summaryBanner = document.getElementById('list-summary-banner');
  const isCustomList = state.activeFilter !== 'all' && state.activeFilter !== 'platinum';

  if (summaryBanner) {
    if (isCustomList && filtered.length > 0) {
      let totalEstHours = 0;
      let totalMissingAch = 0;
      let gamesWithEst = 0;

      filtered.forEach(g => {
        const unlocked = Number(g.achievements_unlocked || 0);
        const total = Number(g.achievements_total || 0);
        if (!g.is_platinum && total > unlocked) {
          totalMissingAch += (total - unlocked);
        }
        const est = getEffectiveEstimate(g);
        if (est.status === 'ok' && Number.isFinite(est.hours)) {
          totalEstHours += est.hours;
          gamesWithEst++;
        }
      });

      const roundedTotal = totalEstHours < 10 ? totalEstHours.toFixed(1) : Math.round(totalEstHours);
      document.getElementById('list-summary-hours').textContent = gamesWithEst > 0 ? `~${roundedTotal} h` : '—';
      document.getElementById('list-summary-missing').textContent = totalMissingAch;
      document.getElementById('list-summary-subtitle').textContent =
        gamesWithEst < filtered.filter(g => !g.is_platinum && g.achievements_total > 0).length
          ? `Spočítáno z ${gamesWithEst} her s dostupným odhadem`
          : `Celkem pro ${filtered.length} ${filtered.length === 1 ? 'hru' : filtered.length < 5 ? 'hry' : 'her'} v seznamu`;

      summaryBanner.classList.remove('hidden');
      syncListRefreshButton();

      const missingAiGames = filtered.filter(g => {
        if (g.is_platinum || getCustomPlatinumHours(g.app_id) !== null) return false;
        const meta = state.aiEstimateMeta?.[Number(g.app_id)];
        return !state.aiEstimates?.[Number(g.app_id)] || meta?.version !== 'v3';
      });

      if (missingAiGames.length > 0) {
        prefetchAiEstimates(missingAiGames, {
          concurrency: 3,
          onProgress: () => renderGames()
        });
      }
    } else {
      summaryBanner.classList.add('hidden');
    }
  }

  if (filtered.length === 0) {
    grid.classList.add('hidden');
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  grid.classList.remove('hidden');
  grid.innerHTML = '';

  filtered.forEach(game => {
    const est = getEffectiveEstimate(game);
    const headerImg = `https://cdn.akamai.steamstatic.com/steam/apps/${game.app_id}/header.jpg`;
    const assignedLists = state.customLists.filter(l => state.listItems.some(i => i.list_id === l.id && i.app_id === game.app_id));

    const card = document.createElement('div');
    card.onclick = () => openGameDetailModal(game.app_id);
    card.className = `group bg-steam-card border border-steam-border rounded-2xl overflow-hidden flex flex-col transition-all duration-200 hover:-translate-y-1 hover:shadow-xl hover:border-sky-500/40 cursor-pointer ${game.is_platinum ? 'platinum-glow' : ''}`;

    const badgesHtml = assignedLists.map(l => `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-steam-bg border border-steam-border text-slate-200">
        <span class="w-1.5 h-1.5 rounded-full" style="background-color: ${l.color}"></span>
        ${escapeHtml(l.name)}
      </span>
    `).join('');

    const estTitle = est.source === 'custom'
      ? `Vlastní odhad celkem ~${est.totalCustom} h (odečten tvůj odehraný čas)`
      : est.source === 'ai'
        ? `AI odhad celkem ~${est.totalAi} h (odečten tvůj odehraný čas)`
        : 'Odhadovaný čas do 100 % podle tvého dosavadního tempa';

    card.innerHTML = `
      <div class="relative aspect-[460/215] bg-steam-bg overflow-hidden">
        <img src="${headerImg}" alt="${escapeHtml(game.name)}" loading="lazy"
          onerror="handleImgError(this, ${game.app_id}, '${escapeHtml(game.name).replace(/'/g, "\\'")}', false)"
          class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
        
        <div class="absolute inset-0 bg-gradient-to-t from-steam-card via-transparent to-transparent opacity-80"></div>

        ${game.rating ? `
          <span class="absolute top-2.5 left-2.5 px-2 py-1 rounded-lg text-xs font-bold bg-slate-950/80 text-amber-300 border border-amber-400/40 backdrop-blur-md">
            ★ ${game.rating}/10
          </span>
        ` : ''}

        <button onclick="togglePlatinum(${game.app_id}, event)" title="${game.is_platinum ? 'Odebrat z vyplatinovaných' : 'Označit jako 100 % Vyplatinováno'}"
          class="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-lg text-xs font-bold backdrop-blur-md border transition cursor-pointer flex items-center gap-1 ${
            game.is_platinum
              ? 'bg-amber-400/95 text-slate-950 border-amber-300 shadow-lg shadow-amber-500/30'
              : 'bg-slate-950/70 text-slate-300 border-white/10 hover:border-amber-400/60 hover:text-amber-300'
          }">
          <span>🏆</span>
          <span>${game.is_platinum ? '100 %' : 'Platina'}</span>
        </button>
      </div>

      <div class="p-4 flex-1 flex flex-col justify-between gap-3">
        <div>
          <h3 class="font-bold text-sm text-white line-clamp-1" title="${escapeHtml(game.name)}">${escapeHtml(game.name)}</h3>
          <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1 text-xs text-slate-400">
            <span>⏱️ ${game.playtime_hours} hod.</span>
            ${game.achievements_total > 0 ? `<span>• 🏆 ${game.achievements_unlocked}/${game.achievements_total}</span>` : ''}
            ${est.status === 'ok'
              ? `<span class="text-sky-400 font-semibold" title="${estTitle}">• ⏳ ${est.label} do 100 %</span>`
              : ((est.status === 'loading' || est.status === 'low_data') && isCustomList
                ? `<span class="text-slate-500 italic" title="Odhad podle typu a žánru hry přes AI">• ⏳ ${est.label}</span>`
                : '')
            }
          </div>
          ${game.note ? `<p class="mt-2 text-[11px] text-slate-300 bg-steam-bg/80 border border-steam-border/70 rounded-lg px-2.5 py-1.5 line-clamp-2">📝 ${escapeHtml(game.note)}</p>` : ''}
        </div>

        <div class="flex flex-wrap gap-1.5 min-h-[22px]">
          ${badgesHtml || '<span class="text-[11px] text-slate-500 italic">Nezařazeno v seznamu</span>'}
        </div>

        <div class="pt-2 border-t border-steam-border/70 flex items-center justify-between gap-2">
          <button onclick="openAssignModal(${game.app_id}, event)"
            class="text-xs font-semibold text-sky-400 hover:text-sky-300 cursor-pointer">
            + Seznam
          </button>
          <button onclick="openNoteModal(${game.app_id}, event)"
            class="text-xs font-semibold text-amber-300/90 hover:text-amber-300 cursor-pointer">
            ★ Poznámka
          </button>
          <a href="https://store.steampowered.com/app/${game.app_id}" target="_blank" rel="noopener" onclick="event.stopPropagation()"
            class="text-[11px] text-slate-500 hover:text-slate-300 transition">
            Steam ↗
          </a>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });
}

window.openGameDetailModal = openGameDetailModal;
window.closeGameDetailModal = closeGameDetailModal;
window.refreshGameAchievements = refreshGameAchievements;
window.filterDetailAchievements = filterDetailAchievements;
window.handleSaveDetailCustomHours = handleSaveDetailCustomHours;
window.refreshAiEstimateForGame = refreshAiEstimateForGame;
window.refreshAllWishlistEstimates = refreshAllWishlistEstimates;
