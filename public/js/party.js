import { supabaseClient, state, escapeHtml, showToast, loadAiEstimates, prefetchAiEstimates } from './state.js';
import { getActiveSession } from './auth.js';
import { getEffectiveEstimate, getCustomPlatinumHours } from './library.js';

let userParties = [];
let activePartyId = null;
let partyMembers = [];
let sharedLists = [];
let activeSharedListId = null;
let sharedListGames = [];
let partyMemberGames = []; // Hry všech členů party pro porovnání progresu

function sanitizeImageUrl(url, fallbackUrl) {
  const trimmed = (url || '').trim();
  if (!trimmed) return fallbackUrl;
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./')
  ) {
    return trimmed;
  }
  return fallbackUrl;
}

function formatHoursEstimate(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return '0 h';
  return `~${hours < 10 ? hours.toFixed(1) : Math.round(hours)} h`;
}

async function ensureValidSession() {
  const session = await getActiveSession();
  if (!session || !session.user) {
    showToast('Přihlášení vypršelo. Přihlas se prosím znovu.', 'error');
    return null;
  }
  return session;
}

export async function loadPartiesData() {
  const session = await getActiveSession();
  if (!session?.user) return;

  const { data: memberships, error } = await supabaseClient
    .from('party_members')
    .select('party_id, role, parties ( id, name, created_by )')
    .eq('user_id', session.user.id);

  if (error) {
    showToast('Chyba při načítání part: ' + error.message, 'error');
    return;
  }

  userParties = (memberships || [])
    .map(m => m.parties)
    .filter(Boolean);

  if (!activePartyId && userParties.length > 0) {
    activePartyId = userParties[0].id;
  } else if (activePartyId && !userParties.some(p => p.id === activePartyId)) {
    activePartyId = userParties[0]?.id || null;
  }

  renderPartySelector();

  if (activePartyId) {
    await loadActivePartyDetails();
  } else {
    document.getElementById('party-empty-state')?.classList.remove('hidden');
    document.getElementById('party-workspace')?.classList.add('hidden');
  }
}

export async function selectParty(partyId) {
  activePartyId = partyId;
  activeSharedListId = null;
  renderPartySelector();
  await loadActivePartyDetails();
}

export async function handleCreateParty(e) {
  e.preventDefault();
  const input = document.getElementById('new-party-name');
  const name = input.value.trim();
  if (!name) return;

  const session = await ensureValidSession();
  if (!session) return;

  const { data: party, error: pErr } = await supabaseClient
    .from('parties')
    .insert({ name, created_by: session.user.id })
    .select()
    .single();

  if (pErr) {
    showToast('Chyba při vytváření party: ' + pErr.message, 'error');
    return;
  }

  const { error: mErr } = await supabaseClient
    .from('party_members')
    .insert({ party_id: party.id, user_id: session.user.id, role: 'owner' });

  if (mErr) {
    showToast('Chyba při přidání zakladatele do party: ' + mErr.message, 'error');
    return;
  }

  input.value = '';
  activePartyId = party.id;
  showToast(`Parta "${name}" byla vytvořena!`, 'success');
  await loadPartiesData();
}

async function loadActivePartyDetails() {
  if (!activePartyId) return;

  document.getElementById('party-empty-state')?.classList.add('hidden');
  document.getElementById('party-workspace')?.classList.remove('hidden');

  const [membersRes, listsRes] = await Promise.all([
    supabaseClient
      .from('party_members')
      .select('user_id, role, profiles ( id, username, avatar_url, banner_url, bio )')
      .eq('party_id', activePartyId),
    supabaseClient
      .from('shared_lists')
      .select('*')
      .eq('party_id', activePartyId)
      .order('created_at', { ascending: true })
  ]);

  partyMembers = (membersRes.data || []).map(m => ({
    role: m.role,
    ...(m.profiles || { id: m.user_id, username: 'Hráč' })
  }));

  sharedLists = listsRes.data || [];

  if (!activeSharedListId && sharedLists.length > 0) {
    activeSharedListId = sharedLists[0].id;
  } else if (activeSharedListId && !sharedLists.some(l => l.id === activeSharedListId)) {
    activeSharedListId = sharedLists[0]?.id || null;
  }

  const memberIds = partyMembers.map(m => m.id);
  if (memberIds.length > 0) {
    const { data: gamesData } = await supabaseClient
      .from('user_games')
      .select('user_id, app_id, name, playtime_hours, achievements_unlocked, achievements_total, is_platinum')
      .in('user_id', memberIds);
    partyMemberGames = gamesData || [];
  } else {
    partyMemberGames = [];
  }

  await loadAiEstimates();
  renderPartyMembers();
  renderSharedListsTabs();
  await loadSharedListGames();
}

function renderPartySelector() {
  const container = document.getElementById('party-selector-list');
  if (!container) return;

  if (userParties.length === 0) {
    container.innerHTML = '<span class="text-xs text-slate-500">Zatím nejsi v žádné partě</span>';
    return;
  }

  container.innerHTML = userParties.map(p => {
    const active = p.id === activePartyId;
    return `
      <button type="button" onclick="selectParty('${p.id}')"
        class="px-3.5 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
          active
            ? 'bg-sky-500/20 text-sky-300 border-sky-400/50 shadow'
            : 'bg-steam-bg text-slate-300 border-steam-border hover:border-slate-500'
        }">
        👥 ${escapeHtml(p.name)}
      </button>
    `;
  }).join('');
}

function renderPartyMembers() {
  const container = document.getElementById('party-members-list');
  if (!container) return;

  container.innerHTML = partyMembers.map(m => {
    const fallbackAvatar = `https://placehold.co/80x80/182032/38bdf8?text=${encodeURIComponent((m.username || 'HR').slice(0, 2).toUpperCase())}`;
    const avatar = sanitizeImageUrl(m.avatar_url, fallbackAvatar);
    return `
      <button type="button" onclick="openPublicProfileModal('${m.id}')" title="Zobrazit profil hráče ${escapeHtml(m.username)}"
        class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-steam-bg hover:bg-steam-hover border border-steam-border transition cursor-pointer text-left">
        <img src="${escapeHtml(avatar)}" alt="" class="w-8 h-8 rounded-lg object-cover border border-sky-400/30 bg-steam-card" />
        <div>
          <div class="text-xs font-bold text-white">${escapeHtml(m.username)}</div>
          <div class="text-[10px] text-slate-400">${m.role === 'owner' ? 'Zakladatel' : 'Člen party'} • Zobrazit profil</div>
        </div>
      </button>
    `;
  }).join('');
}

export async function handleSearchPlayers() {
  const query = document.getElementById('player-search-input').value.trim();
  const resultsEl = document.getElementById('player-search-results');

  if (query.length < 2) {
    resultsEl.innerHTML = '<p class="text-[11px] text-slate-500">Zadej alespoň 2 znaky přezdívky...</p>';
    return;
  }

  const { data, error } = await supabaseClient
    .from('profiles')
    .select('id, username, avatar_url, bio')
    .ilike('username', `%${query}%`)
    .limit(8);

  if (error) {
    resultsEl.innerHTML = '<p class="text-xs text-rose-400">Chyba vyhledávání.</p>';
    return;
  }

  if (!data || data.length === 0) {
    resultsEl.innerHTML = '<p class="text-xs text-slate-400">Žádný hráč s touto přezdívkou nebyl nalezen.</p>';
    return;
  }

  resultsEl.innerHTML = data.map(p => {
    const alreadyInParty = partyMembers.some(m => m.id === p.id);
    const fallbackAvatar = `https://placehold.co/64x64/182032/38bdf8?text=${encodeURIComponent((p.username || 'HR').slice(0, 2).toUpperCase())}`;
    const avatar = sanitizeImageUrl(p.avatar_url, fallbackAvatar);

    return `
      <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-steam-bg border border-steam-border">
        <button type="button" onclick="openPublicProfileModal('${p.id}')" class="flex items-center gap-2.5 text-left min-w-0 cursor-pointer hover:opacity-85">
          <img src="${escapeHtml(avatar)}" alt="" class="w-8 h-8 rounded-lg object-cover shrink-0 bg-steam-card" />
          <div class="min-w-0">
            <div class="text-xs font-bold text-white truncate">${escapeHtml(p.username)}</div>
            <div class="text-[10px] text-sky-400">Zobrazit profil</div>
          </div>
        </button>

        ${alreadyInParty
          ? '<span class="text-[11px] text-emerald-400 font-semibold px-2">V partě ✓</span>'
          : `<button type="button" onclick="addPlayerToParty('${p.id}', '${escapeHtml(p.username).replace(/'/g, "\\'")}')"
              class="px-2.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold cursor-pointer shrink-0">
              + Přidat
            </button>`
        }
      </div>
    `;
  }).join('');
}

export async function addPlayerToParty(userId, username) {
  const session = await ensureValidSession();
  if (!session) return;

  if (!activePartyId) {
    showToast('Nejprve vytvoř nebo vyber partu.', 'error');
    return;
  }

  const { error } = await supabaseClient
    .from('party_members')
    .insert({ party_id: activePartyId, user_id: userId, role: 'member' });

  if (error) {
    showToast('Nepodařilo se přidat hráče: ' + error.message, 'error');
    return;
  }

  showToast(`Hráč ${username} byl přidán do party!`, 'success');
  await loadActivePartyDetails();
  await handleSearchPlayers();
}

export async function openPublicProfileModal(userId) {
  const [{ data: profile }, { data: games }] = await Promise.all([
    supabaseClient.from('profiles').select('*').eq('id', userId).single(),
    supabaseClient.from('user_games').select('*').eq('user_id', userId)
  ]);

  if (!profile) return;

  const userGameList = games || [];
  const totalGames = userGameList.length;
  const totalPlatinums = userGameList.filter(g => g.is_platinum).length;
  const totalHours = userGameList.reduce((sum, g) => sum + Number(g.playtime_hours || 0), 0);
  const startedWithAch = userGameList.filter(g => Number(g.achievements_total) > 0 && Number(g.achievements_unlocked) > 0);
  const avgCompletion = startedWithAch.length > 0
    ? Math.round(startedWithAch.reduce((sum, g) => sum + (Number(g.achievements_unlocked) / Number(g.achievements_total)) * 100, 0) / startedWithAch.length)
    : 0;

  const fallbackAvatar = `https://placehold.co/120x120/182032/38bdf8?text=${encodeURIComponent((profile.username || 'HR').slice(0, 2).toUpperCase())}`;
  document.getElementById('pub-prof-avatar').src = sanitizeImageUrl(profile.avatar_url, fallbackAvatar);
  document.getElementById('pub-prof-username').textContent = profile.username;
  document.getElementById('pub-prof-bio').textContent = profile.bio || 'Hráč zatím nenapsal žádné bio.';

  const bannerEl = document.getElementById('pub-prof-banner');
  const safeBanner = sanitizeImageUrl(profile.banner_url, '');
  if (safeBanner) {
    bannerEl.src = safeBanner;
    bannerEl.classList.remove('hidden');
  } else {
    bannerEl.removeAttribute('src');
    bannerEl.classList.add('hidden');
  }

  document.getElementById('pub-stat-games').textContent = totalGames;
  document.getElementById('pub-stat-platinums').textContent = totalPlatinums;
  document.getElementById('pub-stat-agcr').textContent = `${avgCompletion} %`;
  document.getElementById('pub-stat-hours').textContent = `${totalHours.toFixed(1)} h`;

  const topGames = [...userGameList]
    .filter(g => g.rating || (g.note && g.note.trim() !== '') || g.is_platinum)
    .sort((a, b) => (Number(b.rating || 0) - Number(a.rating || 0)) || (Number(b.playtime_hours) - Number(a.playtime_hours)))
    .slice(0, 6);

  const gamesContainer = document.getElementById('pub-prof-games');
  if (topGames.length === 0) {
    gamesContainer.innerHTML = '<p class="text-xs text-slate-500 italic">Hráč zatím nemá žádné ohodnocené hry ani platiny.</p>';
  } else {
    gamesContainer.innerHTML = topGames.map(g => `
      <div class="flex items-start justify-between gap-3 p-2.5 rounded-xl bg-steam-bg border border-steam-border">
        <div class="min-w-0">
          <div class="text-xs font-bold text-white truncate">${g.is_platinum ? '🏆 ' : ''}${escapeHtml(g.name)}</div>
          ${g.note ? `<p class="text-[11px] text-slate-400 mt-0.5 line-clamp-2">${escapeHtml(g.note)}</p>` : ''}
        </div>
        ${g.rating ? `<span class="shrink-0 px-2 py-0.5 rounded-md bg-amber-400/15 border border-amber-400/30 text-amber-300 text-xs font-bold">★ ${g.rating}/10</span>` : ''}
      </div>
    `).join('');
  }

  document.getElementById('public-profile-modal').classList.remove('hidden');
}

export function closePublicProfileModal() {
  document.getElementById('public-profile-modal').classList.add('hidden');
}

export async function handleCreateSharedList(e) {
  e.preventDefault();
  const session = await ensureValidSession();
  if (!session || !activePartyId) return;

  const input = document.getElementById('new-shared-list-name');
  const name = input.value.trim();
  if (!name) return;

  const { data, error } = await supabaseClient
    .from('shared_lists')
    .insert({
      party_id: activePartyId,
      name,
      created_by: session.user.id
    })
    .select()
    .single();

  if (error) {
    showToast('Chyba při vytváření sdíleného seznamu: ' + error.message, 'error');
    return;
  }

  input.value = '';
  sharedLists.push(data);
  activeSharedListId = data.id;
  renderSharedListsTabs();
  await loadSharedListGames();
  showToast(`Sdílený seznam "${name}" vytvořen!`, 'success');
}

export async function selectSharedList(listId) {
  activeSharedListId = listId;
  renderSharedListsTabs();
  await loadSharedListGames();
}

function renderSharedListsTabs() {
  const container = document.getElementById('shared-lists-tabs');
  const addGameBar = document.getElementById('shared-add-game-bar');
  if (!container) return;

  if (sharedLists.length === 0) {
    container.innerHTML = '<span class="text-xs text-slate-400">Zatím žádný sdílený seznam. Vytvořte první výše!</span>';
    addGameBar.classList.add('hidden');
    document.getElementById('shared-games-list').innerHTML = '';
    return;
  }

  addGameBar.classList.remove('hidden');

  const selectEl = document.getElementById('shared-game-select');
  const uniqueGamesMap = new Map();
  partyMemberGames.forEach(g => {
    if (!uniqueGamesMap.has(g.app_id)) {
      uniqueGamesMap.set(g.app_id, g.name);
    }
  });
  const sortedOptions = [...uniqueGamesMap.entries()].sort((a, b) => a[1].localeCompare(b[1], 'cs'));
  selectEl.innerHTML = '<option value="">-- Vyber hru z knihoven členů party --</option>' +
    sortedOptions.map(([id, name]) => `<option value="${id}">${escapeHtml(name)}</option>`).join('');

  container.innerHTML = sharedLists.map(l => {
    const active = l.id === activeSharedListId;
    return `
      <button type="button" onclick="selectSharedList('${l.id}')"
        class="px-3.5 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
          active
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
            : 'bg-steam-bg text-slate-300 border-steam-border hover:border-slate-500'
        }">
        📋 ${escapeHtml(l.name)}
      </button>
    `;
  }).join('');
}

async function loadSharedListGames() {
  const container = document.getElementById('shared-games-list');
  if (!activeSharedListId) {
    container.innerHTML = '';
    return;
  }

  const { data, error } = await supabaseClient
    .from('shared_list_games')
    .select('*')
    .eq('list_id', activeSharedListId)
    .order('id', { ascending: true });

  if (error) {
    showToast('Chyba při načítání her v seznamu.', 'error');
    return;
  }

  sharedListGames = data || [];
  renderSharedListGames();

  const missingAiGames = sharedListGames
    .map(item => ({
      app_id: Number(item.app_id),
      name: item.game_name
    }))
    .filter(g => g.app_id && getCustomPlatinumHours(g.app_id) === null && !state.aiEstimates?.[g.app_id]);

  if (missingAiGames.length > 0) {
    prefetchAiEstimates(missingAiGames, {
      concurrency: 3,
      onProgress: () => renderSharedListGames()
    });
  }
}

export async function handleAddGameToSharedList(e) {
  e.preventDefault();
  const session = await ensureValidSession();
  if (!session || !activeSharedListId) return;

  const selectEl = document.getElementById('shared-game-select');
  const appId = Number(selectEl.value);
  if (!appId) return;

  const gameName = selectEl.options[selectEl.selectedIndex].text;

  const { error } = await supabaseClient
    .from('shared_list_games')
    .upsert({
      list_id: activeSharedListId,
      app_id: appId,
      game_name: gameName,
      status: 'playing',
      added_by: session.user.id
    }, { onConflict: 'list_id,app_id' });

  if (error) {
    showToast('Chyba při přidávání hry: ' + error.message, 'error');
    return;
  }

  selectEl.value = '';
  showToast(`Hra "${gameName}" přidána do sdíleného seznamu!`, 'success');
  await loadSharedListGames();
}

export async function updateSharedGameField(rowId, field, value) {
  const session = await ensureValidSession();
  if (!session) return;

  const { error } = await supabaseClient
    .from('shared_list_games')
    .update({ [field]: value })
    .eq('id', rowId);

  if (error) {
    showToast('Chyba při ukládání změny: ' + error.message, 'error');
  } else {
    showToast('Sdílený seznam aktualizován.', 'success');
  }
}

export async function removeSharedGame(rowId) {
  const session = await ensureValidSession();
  if (!session) return;

  const { error } = await supabaseClient
    .from('shared_list_games')
    .delete()
    .eq('id', rowId);

  if (error) {
    showToast('Chyba při odebírání hry.', 'error');
    return;
  }

  sharedListGames = sharedListGames.filter(g => g.id !== rowId);
  renderSharedListGames();
  showToast('Hra odebrána ze sdíleného seznamu.', 'info');
}

function buildSharedListSummaryHtml() {
  if (sharedListGames.length === 0 || partyMembers.length === 0) return '';

  const currentUserId = state.currentUser?.id;
  const orderedMembers = [...partyMembers].sort((a, b) => {
    if (a.id === currentUserId) return -1;
    if (b.id === currentUserId) return 1;
    return (a.username || '').localeCompare(b.username || '', 'cs');
  });

  const cardsHtml = orderedMembers.map(member => {
    let unlockedSum = 0;
    let totalSum = 0;
    let missingSum = 0;
    let estHoursSum = 0;
    let gamesWithEst = 0;
    let ownedCount = 0;
    let platinumCount = 0;

    sharedListGames.forEach(item => {
      const safeAppId = Number(item.app_id) || 0;
      const mGame = partyMemberGames.find(g => g.user_id === member.id && Number(g.app_id) === safeAppId);
      if (!mGame) return;

      ownedCount++;
      if (mGame.is_platinum) platinumCount++;

      const unl = Number(mGame.achievements_unlocked || 0);
      const tot = Number(mGame.achievements_total || 0);
      unlockedSum += unl;
      totalSum += tot;

      if (!mGame.is_platinum && tot > unl) {
        missingSum += (tot - unl);
      }

      if (!mGame.is_platinum) {
        const est = getEffectiveEstimate(mGame, member.id);
        if (est.status === 'ok' && Number.isFinite(est.hours)) {
          estHoursSum += est.hours;
          gamesWithEst++;
        }
      }
    });

    const isMe = member.id === currentUserId;

    return `
      <div class="bg-steam-bg/90 border ${isMe ? 'border-sky-500/40' : 'border-steam-border'} rounded-xl p-3.5">
        <div class="flex items-center justify-between gap-2 mb-2">
          <div class="text-xs font-extrabold text-white truncate">
            ${escapeHtml(member.username)} ${isMe ? '<span class="text-[10px] text-sky-400 font-semibold">(Ty)</span>' : ''}
          </div>
          <span class="text-[10px] text-slate-400 shrink-0">${ownedCount}/${sharedListGames.length} her • 🏆 ${platinumCount}</span>
        </div>

        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="bg-steam-surface rounded-lg px-2 py-1.5 border border-steam-border/70">
            <div class="text-[10px] text-slate-400">Odhad 100 %</div>
            <div class="text-sm font-extrabold text-sky-400">${gamesWithEst > 0 ? formatHoursEstimate(estHoursSum) : '—'}</div>
          </div>
          <div class="bg-steam-surface rounded-lg px-2 py-1.5 border border-steam-border/70">
            <div class="text-[10px] text-slate-400">Achievementy</div>
            <div class="text-sm font-extrabold text-white">${totalSum > 0 ? `${unlockedSum}/${totalSum}` : '0'}</div>
          </div>
          <div class="bg-steam-surface rounded-lg px-2 py-1.5 border border-amber-500/30">
            <div class="text-[10px] text-amber-300/80">Chybí</div>
            <div class="text-sm font-extrabold text-amber-400">${missingSum}</div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  return `
    <div class="bg-gradient-to-r from-steam-bg to-sky-950/25 border border-sky-500/30 rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sm">🎯</div>
          <div>
            <div class="text-xs font-bold text-white">Souhrn dokončení seznamu podle hráčů</div>
            <div class="text-[11px] text-slate-400">Stejný odhad hodin do 100 % jako v seznamu „Chci platinovat“</div>
          </div>
        </div>
        <span class="text-[11px] text-slate-400 font-mono">${sharedListGames.length} her</span>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        ${cardsHtml}
      </div>
    </div>
  `;
}

function renderSharedListGames() {
  const container = document.getElementById('shared-games-list');
  if (sharedListGames.length === 0) {
    container.innerHTML = '<div class="text-center py-10 text-xs text-slate-400 bg-steam-bg/50 rounded-xl border border-dashed border-steam-border">V tomto sdíleném seznamu zatím nejsou žádné hry. Přidejte první hru výše!</div>';
    return;
  }

  const currentUserId = state.currentUser?.id;
  const orderedMembers = [...partyMembers].sort((a, b) => {
    if (a.id === currentUserId) return -1;
    if (b.id === currentUserId) return 1;
    return (a.username || '').localeCompare(b.username || '', 'cs');
  });

  const summaryHtml = buildSharedListSummaryHtml();

  const cardsHtml = sharedListGames.map(item => {
    const safeAppId = Number(item.app_id) || 0;
    const headerImg = `https://cdn.akamai.steamstatic.com/steam/apps/${safeAppId}/header.jpg`;

    const memberProgressHtml = orderedMembers.map(member => {
      const mGame = partyMemberGames.find(g => g.user_id === member.id && Number(g.app_id) === safeAppId);
      if (!mGame) {
        return `
          <div class="flex items-center justify-between text-xs bg-steam-bg/70 px-3 py-2 rounded-lg border border-steam-border/60">
            <span class="font-semibold text-slate-300">${escapeHtml(member.username)}</span>
            <span class="text-slate-500 italic">Nevlastní / nenačteno</span>
          </div>
        `;
      }

      const unl = Number(mGame.achievements_unlocked || 0);
      const tot = Number(mGame.achievements_total || 0);
      const missing = (!mGame.is_platinum && tot > unl) ? (tot - unl) : 0;
      const pct = tot > 0 ? Math.round((unl / tot) * 100) : (mGame.is_platinum ? 100 : 0);
      const est = mGame.is_platinum ? null : getEffectiveEstimate(mGame, member.id);

      const estBadge = mGame.is_platinum
        ? '<span class="text-amber-300 font-semibold">100 % hotovo</span>'
        : (est?.status === 'ok'
          ? `<span class="text-sky-400 font-semibold">⏳ ${est.label} do 100 %</span>`
          : '<span class="text-slate-500 italic">Odhad —</span>');

      return `
        <div class="bg-steam-bg/90 px-3 py-2 rounded-lg border ${mGame.is_platinum ? 'border-amber-400/50' : 'border-steam-border/70'}">
          <div class="flex items-center justify-between text-xs mb-1 gap-2">
            <span class="font-bold text-white flex items-center gap-1.5 truncate">
              ${mGame.is_platinum ? '🏆' : '🎮'} ${escapeHtml(member.username)}
            </span>
            <span class="text-slate-300 font-mono text-[11px] shrink-0">
              ${tot > 0 ? `${unl}/${tot} (${pct} %)` : 'Bez ach.'} • ⏱️ ${mGame.playtime_hours} h
            </span>
          </div>
          <div class="w-full h-1.5 bg-steam-surface rounded-full overflow-hidden mb-1.5">
            <div class="h-full ${pct === 100 ? 'bg-amber-400' : 'bg-sky-400'}" style="width: ${pct}%"></div>
          </div>
          <div class="flex items-center justify-between text-[10px] text-slate-400">
            <span>${tot > 0 ? `Chybí: ${missing}` : 'Bez achievementů'}</span>
            ${estBadge}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="bg-steam-card border border-steam-border rounded-2xl p-4 flex flex-col lg:flex-row gap-4">
        <div class="w-full lg:w-56 shrink-0">
          <img src="${headerImg}" alt="${escapeHtml(item.game_name)}"
            onerror="handleImgError(this, ${safeAppId}, '${escapeHtml(item.game_name).replace(/'/g, "\\'")}', false)"
            class="w-full aspect-[460/215] object-cover rounded-xl bg-steam-bg border border-steam-border" />
          <div class="mt-2.5 flex items-center justify-between gap-2">
            <select onchange="updateSharedGameField('${item.id}', 'status', this.value)"
              class="flex-1 px-2.5 py-1.5 bg-steam-bg border border-steam-border rounded-lg text-xs text-white focus:outline-none focus:border-sky-400">
              <option value="planned" ${item.status === 'planned' ? 'selected' : ''}>📅 Plánujeme</option>
              <option value="playing" ${item.status === 'playing' ? 'selected' : ''}>🎮 Hrajeme spolu</option>
              <option value="completed" ${item.status === 'completed' ? 'selected' : ''}>🏆 Dohráno / 100 %</option>
            </select>
            <button type="button" onclick="removeSharedGame('${item.id}')" title="Odebrat ze seznamu"
              class="p-1.5 rounded-lg bg-steam-bg hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-steam-border transition cursor-pointer">
              ✕
            </button>
          </div>
        </div>

        <div class="flex-1 min-w-0 flex flex-col justify-between gap-3">
          <div>
            <div class="flex items-center justify-between gap-2 mb-2">
              <h4 class="font-bold text-base text-white truncate">${escapeHtml(item.game_name)}</h4>
              <a href="https://store.steampowered.com/app/${safeAppId}" target="_blank" rel="noopener" class="text-[11px] text-slate-400 hover:text-sky-400 shrink-0">Steam ↗</a>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
              ${memberProgressHtml}
            </div>
          </div>

          <div>
            <label class="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">Společná poznámka party (editovatelná všemi)</label>
            <input type="text" value="${escapeHtml(item.shared_note || '')}"
              onchange="updateSharedGameField('${item.id}', 'shared_note', this.value)"
              placeholder="Např. Chybí nám dohrát poslední kapitolu na Veteran..."
              class="w-full px-3 py-2 bg-steam-bg border border-steam-border rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-sky-400" />
          </div>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = summaryHtml + cardsHtml;
}

export const loadPartiesAndWorkspace = loadPartiesData;
export const handleInvitePlayer = addPlayerToParty;
export const handleUpdateSharedItem = updateSharedGameField;
export const handleDeleteSharedItem = removeSharedGame;
