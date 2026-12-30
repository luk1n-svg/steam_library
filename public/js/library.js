import {
  supabaseClient,
  state,
  escapeHtml,
  showToast,
  fetchAiEstimateForGame,
  estimateRemainingHours
} from './state.js';
import { getActiveSession } from './auth.js';

let isBulkEstimating = false;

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

export async function loadUserData() {
  const session = await getActiveSession();
  const userId = session?.user?.id || state.currentUser?.id;
  if (!userId) return;

  const loadingEl = document.getElementById('loading-state');
  loadingEl?.classList.remove('hidden');

  try {
    const [gamesRes, listsRes] = await Promise.all([
      supabaseClient
        .from('user_games')
        .select('*')
        .eq('user_id', userId),
      supabaseClient
        .from('custom_lists')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
    ]);

    if (gamesRes.error) throw gamesRes.error;
    if (listsRes.error) throw listsRes.error;

    state.userGames = gamesRes.data || [];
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
    titleEl.textContent = 'Všechny hry';
    subtitleEl.textContent = 'Kompletní přehled tvé naimportované knihovny';
  } else if (filter === 'platinum') {
    const el = document.getElementById('nav-platinum');
    if (el) el.className = 'nav-item w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 transition cursor-pointer';
    titleEl.textContent = 'Vyplatinováno (100 %)';
    subtitleEl.textContent = 'Hry se splněnými platinovými trofejemi';
  } else if (filter.startsWith('list:')) {
    const listId = filter.replace('list:', '');
    const list = state.customLists.find(l => l.id === listId);
    titleEl.textContent = list ? list.name : 'Vlastní seznam';
    subtitleEl.textContent = 'Hry zařazené do tohoto seznamu';
  }

  renderCustomListsNav();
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
    `Součet pro ${gamesToRender.length} her v seznamu (${gamesWithEst} s odhadem)`;
  document.getElementById('list-summary-hours').textContent =
    gamesWithEst > 0 ? `~${totalHours < 10 ? totalHours.toFixed(1) : Math.round(totalHours)} h` : '—';
  document.getElementById('list-summary-missing').textContent = String(totalMissing);
}

export function renderGames() {
  const grid = document.getElementById('games-grid');
  const emptyState = document.getElementById('empty-state');
  const search = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
  const sort = document.getElementById('sort-select')?.value || 'hours';

  let list = [...state.userGames];

  if (state.activeFilter === 'platinum') {
    list = list.filter(g => g.is_platinum);
  } else if (typeof state.activeFilter === 'string' && state.activeFilter.startsWith('list:')) {
    const listId = state.activeFilter.replace('list:', '');
    const appIdsInList = new Set(
      state.listItems.filter(i => i.list_id === listId).map(i => Number(i.app_id))
    );
    list = list.filter(g => appIdsInList.has(Number(g.app_id)));
  }

  if (search) {
    list = list.filter(g => (g.name || '').toLowerCase().includes(search));
  }

  list.sort((a, b) => {
    if (sort === 'name') return (a.name || '').localeCompare(b.name || '', 'cs');
    if (sort === 'platinum') return (b.is_platinum ? 1 : 0) - (a.is_platinum ? 1 : 0) || (b.playtime_hours - a.playtime_hours);
    if (sort === 'rating') return (Number(b.rating || 0) - Number(a.rating || 0)) || (b.playtime_hours - a.playtime_hours);
    return Number(b.playtime_hours || 0) - Number(a.playtime_hours || 0);
  });

  updateListSummaryBanner(list);

  if (list.length === 0) {
    grid.innerHTML = '';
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
            onerror="handleImgError(this, ${safeAppId}, '${escapeHtml(game.name).replace(/'/g, "\\'")}', false)"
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

async function runBulkEstimateRefresh(games, { statusElId, btnIds = [], labelDone }) {
  if (isBulkEstimating) return;

  const targets = (games || []).filter(g => g && !g.is_platinum && Number(g.app_id) > 0);
  if (targets.length === 0) {
    showToast('Všechny hry v tomto výběru už jsou vyplatinované.', 'info');
    return;
  }

  isBulkEstimating = true;
  const statusEl = statusElId ? document.getElementById(statusElId) : null;
  const buttons = btnIds.map(id => document.getElementById(id)).filter(Boolean);

  const progressWrap = document.getElementById('bulk-estimate-progress');
  const progressLabel = document.getElementById('bulk-estimate-label');
  const progressCount = document.getElementById('bulk-estimate-count');
  const progressBar = document.getElementById('bulk-estimate-bar');
  const progressRemaining = document.getElementById('bulk-estimate-remaining');

  if (progressWrap) progressWrap.classList.remove('hidden');

  buttons.forEach(btn => {
    btn.disabled = true;
    btn.dataset.origText = btn.textContent;
    btn.textContent = '↻ Přepočítávám...';
  });

  let updated = 0;
  let failed = 0;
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
      const game = targets[i];
      updateProgressUI(i, game.name);
      if (statusEl) {
        statusEl.textContent = `Přepočítávám ${i + 1}/${total}: ${game.name}`;
      }

      const hours = await fetchAiEstimateForGame(game.app_id, game.name, { force: true }).catch(() => null);
      if (hours) {
        updated++;
      } else {
        failed++;
      }

      updateProgressUI(i + 1, targets[i + 1]?.name || '');
      renderGames();
      await new Promise(resolve => setTimeout(resolve, 350));
    }

    if (statusEl) {
      statusEl.textContent = `Hotovo: ${updated}/${total}` + (failed ? `, bez odhadu ${failed}` : '');
    }

    showToast(
      `${labelDone}: ${updated}/${total}` + (failed ? `, bez odhadu ${failed}` : ''),
      updated > 0 ? 'success' : 'info'
    );
  } finally {
    isBulkEstimating = false;
    buttons.forEach(btn => {
      btn.disabled = false;
      if (btn.dataset.origText) btn.textContent = btn.dataset.origText;
    });
    if (progressWrap) {
      setTimeout(() => progressWrap.classList.add('hidden'), 3500);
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
          <input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleGameInList('${list.id}', ${Number(appId)}, this.checked)"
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

export async function toggleGameInList(listId, appId, checked) {
  if (checked) {
    const { error } = await supabaseClient
      .from('list_items')
      .upsert({ list_id: listId, app_id: Number(appId) }, { onConflict: 'list_id,app_id' });
    if (!error) {
      state.listItems.push({ list_id: listId, app_id: Number(appId) });
    }
  } else {
    const { error } = await supabaseClient
      .from('list_items')
      .delete()
      .eq('list_id', listId)
      .eq('app_id', Number(appId));
    if (!error) {
      state.listItems = state.listItems.filter(i => !(i.list_id === listId && Number(i.app_id) === Number(appId)));
    }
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

window.loadUserData = loadUserData;
window.handleRefreshAllEstimates = handleRefreshAllEstimates;
window.handleRefreshWishlistEstimates = handleRefreshWishlistEstimates;
