import { supabaseClient, state, escapeHtml, showToast, estimateRemainingHours, loadAiEstimates, fetchAiEstimateForGame } from './state.js';
import { renderAchievementsTable } from './achievements.js';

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

export async function togglePlatinum(appId) {
  const game = state.userGames.find(g => g.app_id === appId);
  if (!game) return;

  const newState = !game.is_platinum;
  game.is_platinum = newState;
  updateCounters();
  renderGames();
  renderAchievementsTable();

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
    showToast('Chyba při ukládání změny.', 'error');
  } else {
    showToast(newState ? `🏆 ${game.name} označeno jako Vyplatinováno!` : `Odebráno z vyplatinovaných.`, 'success');
  }
}

export function openNoteModal(appId) {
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

export function openAssignModal(appId) {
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

  // Zobrazení souhrnu pro vlastní seznamy (např. "Chci vyplatinovat")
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
        const est = estimateRemainingHours(g);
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

      // Automatické dotažení AI odhadů pro hry v seznamu, které je ještě nemají
      const missingAiGames = filtered.filter(
        g => !g.is_platinum && !state.aiEstimates?.[g.app_id]
      );

      if (missingAiGames.length > 0) {
        window.__fetchingAiIds = window.__fetchingAiIds || new Set();
        missingAiGames.forEach(g => {
          if (window.__fetchingAiIds.has(g.app_id)) return;
          window.__fetchingAiIds.add(g.app_id);

          fetchAiEstimateForGame(g.app_id, g.name)
            .then(hours => {
              if (hours) renderGames();
            })
            .catch(() => {})
            .finally(() => {
              window.__fetchingAiIds.delete(g.app_id);
            });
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
    const est = estimateRemainingHours(game);
    const headerImg = `https://cdn.akamai.steamstatic.com/steam/apps/${game.app_id}/header.jpg`;
    const assignedLists = state.customLists.filter(l => state.listItems.some(i => i.list_id === l.id && i.app_id === game.app_id));

    const card = document.createElement('div');
    card.className = `group bg-steam-card border border-steam-border rounded-2xl overflow-hidden flex flex-col transition-all duration-200 hover:-translate-y-1 hover:shadow-xl ${game.is_platinum ? 'platinum-glow' : ''}`;

    const badgesHtml = assignedLists.map(l => `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-steam-bg border border-steam-border text-slate-200">
        <span class="w-1.5 h-1.5 rounded-full" style="background-color: ${l.color}"></span>
        ${escapeHtml(l.name)}
      </span>
    `).join('');

    const estTitle = est.source === 'ai'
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

        <button onclick="togglePlatinum(${game.app_id})" title="${game.is_platinum ? 'Odebrat z vyplatinovaných' : 'Označit jako 100 % Vyplatinováno'}"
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
              : (est.status === 'low_data' && isCustomList
                ? `<span class="text-slate-500 italic" title="Čekám na AI odhad ze serveru">• ⏳ ${est.label}</span>`
                : '')
            }
          </div>
          ${game.note ? `<p class="mt-2 text-[11px] text-slate-300 bg-steam-bg/80 border border-steam-border/70 rounded-lg px-2.5 py-1.5 line-clamp-2">📝 ${escapeHtml(game.note)}</p>` : ''}
        </div>

        <div class="flex flex-wrap gap-1.5 min-h-[22px]">
          ${badgesHtml || '<span class="text-[11px] text-slate-500 italic">Nezařazeno v seznamu</span>'}
        </div>

        <div class="pt-2 border-t border-steam-border/70 flex items-center justify-between gap-2">
          <button onclick="openAssignModal(${game.app_id})"
            class="text-xs font-semibold text-sky-400 hover:text-sky-300 cursor-pointer">
            + Seznam
          </button>
          <button onclick="openNoteModal(${game.app_id})"
            class="text-xs font-semibold text-amber-300/90 hover:text-amber-300 cursor-pointer">
            ★ Poznámka
          </button>
          <a href="https://store.steampowered.com/app/${game.app_id}" target="_blank" rel="noopener"
            class="text-[11px] text-slate-500 hover:text-slate-300 transition">
            Steam ↗
          </a>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });
}