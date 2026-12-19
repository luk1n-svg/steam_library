import { state, escapeHtml } from './state.js';

function formatLastAchievement(isoValue) {
  if (!isoValue) return '<span class="text-slate-500">—</span>';
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return '<span class="text-slate-500">—</span>';
  return date.toLocaleDateString('cs-CZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

export function renderAchievementsTable() {
  const tbody = document.getElementById('achievements-table-body');
  if (!tbody) return;

  const query = (document.getElementById('ach-search-input')?.value || '').toLowerCase().trim();
  const sortBy = document.getElementById('ach-sort-select')?.value || 'hours';

  const totalHours = state.userGames.reduce((sum, g) => sum + Number(g.playtime_hours || 0), 0);
  const totalUnlocked = state.userGames.reduce((sum, g) => sum + Number(g.achievements_unlocked || 0), 0);
  const totalPlatinums = state.userGames.filter(g => g.is_platinum).length;

  document.getElementById('ach-stat-games').textContent = state.userGames.length;
  document.getElementById('ach-stat-unlocked').textContent = totalUnlocked;
  document.getElementById('ach-stat-platinums').textContent = totalPlatinums;
  document.getElementById('ach-stat-hours').textContent = `${totalHours.toFixed(1)} h`;

  let list = [...state.userGames];
  if (query) {
    list = list.filter(g => g.name.toLowerCase().includes(query));
  }

  list.sort((a, b) => {
    const aUnl = Number(a.achievements_unlocked || 0);
    const bUnl = Number(b.achievements_unlocked || 0);
    const aTot = Number(a.achievements_total || 0);
    const bTot = Number(b.achievements_total || 0);
    const aPct = aTot > 0 ? (aUnl / aTot) : 0;
    const bPct = bTot > 0 ? (bUnl / bTot) : 0;

    if (sortBy === 'name') return a.name.localeCompare(b.name, 'cs');
    if (sortBy === 'unlocked') return bUnl - aUnl;
    if (sortBy === 'total') return bTot - aTot;
    if (sortBy === 'percent') return bPct - aPct;
    return Number(b.playtime_hours || 0) - Number(a.playtime_hours || 0);
  });

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-10 text-center text-xs text-slate-400">Žádné hry k zobrazení.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(game => {
    const unlocked = Number(game.achievements_unlocked || 0);
    const total = Number(game.achievements_total || 0);
    const percent = total > 0 ? Math.round((unlocked / total) * 100) : (game.is_platinum ? 100 : 0);
    const headerImg = `https://cdn.akamai.steamstatic.com/steam/apps/${game.app_id}/capsule_sm_120.jpg`;

    return `
      <tr class="hover:bg-steam-card/60 transition">
        <td class="py-3 px-4">
          <div class="flex items-center gap-3">
            <img src="${headerImg}" alt="" onerror="handleImgError(this, ${game.app_id}, '', true)" class="w-16 h-8 object-cover rounded-md bg-steam-bg shrink-0" />
            <div>
              <div class="font-semibold text-white text-xs sm:text-sm">${escapeHtml(game.name)}</div>
              <div class="text-[11px] text-slate-500 font-mono">AppID: ${game.app_id}</div>
            </div>
          </div>
        </td>
        <td class="py-3 px-4 text-right font-medium text-slate-200 whitespace-nowrap">
          ${game.playtime_hours} hod.
        </td>
        <td class="py-3 px-4 text-center font-mono text-xs text-slate-300 whitespace-nowrap">
          ${total > 0 ? `${unlocked} / ${total}` : '<span class="text-slate-500">Bez achievementů</span>'}
        </td>
        <td class="py-3 px-4 text-center text-xs text-slate-300 whitespace-nowrap">
          ${formatLastAchievement(game.last_achievement_at)}
        </td>
        <td class="py-3 px-4">
          <div class="flex items-center gap-2">
            <div class="flex-1 h-2 bg-steam-bg rounded-full overflow-hidden border border-steam-border">
              <div class="h-full ${percent === 100 ? 'bg-amber-400' : 'bg-sky-400'} transition-all" style="width: ${percent}%"></div>
            </div>
            <span class="text-xs font-semibold w-9 text-right ${percent === 100 ? 'text-amber-400' : 'text-slate-400'}">${percent}%</span>
          </div>
        </td>
        <td class="py-3 px-4 text-right whitespace-nowrap">
          <button onclick="togglePlatinum(${game.app_id})"
            class="px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
              game.is_platinum
                ? 'bg-amber-400/20 text-amber-300 border-amber-400/40'
                : 'bg-steam-bg text-slate-400 border-steam-border hover:text-white'
            }">
            ${game.is_platinum ? '🏆 100 %' : 'Označit 100 %'}
          </button>
        </td>
      </tr>
    `;
  }).join('');
}
