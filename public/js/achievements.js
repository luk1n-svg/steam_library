import { state, escapeHtml } from './state.js';

let achSortKey = null;
let achSortDir = null; // 'asc' | 'desc' | null

const ACH_COLUMNS = [
  { key: 'name', label: 'Hra', align: 'text-left', extraClass: '' },
  { key: 'hours', label: 'Odehráno', align: 'text-right', extraClass: '' },
  { key: 'unlocked', label: 'Achievementy', align: 'text-center', extraClass: '' },
  { key: 'last_ach', label: 'Poslední ach.', align: 'text-center', extraClass: '' },
  { key: 'percent', label: 'Postup', align: 'text-left', extraClass: 'w-48' },
  { key: 'status', label: 'Stav', align: 'text-right', extraClass: '' }
];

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

function getPercent(game) {
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  if (total > 0) return unlocked / total;
  return game.is_platinum ? 1 : 0;
}

function getTimestamp(isoValue) {
  if (!isoValue) return 0;
  const ts = new Date(isoValue).getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

function renderTableHeader() {
  const theadRow = document.getElementById('achievements-table-head');
  if (!theadRow) return;

  theadRow.innerHTML = ACH_COLUMNS.map(col => {
    const isActive = achSortKey === col.key && achSortDir !== null;
    const arrow = isActive ? (achSortDir === 'asc' ? ' ↑' : ' ↓') : '';
    const activeCls = isActive
      ? 'text-sky-400 decoration-sky-400'
      : 'text-slate-400 decoration-slate-500 hover:text-white';

    return `
      <th class="py-3.5 px-4 ${col.align} ${col.extraClass}">
        <button
          type="button"
          onclick="toggleAchievementSort('${col.key}')"
          class="underline underline-offset-4 transition cursor-pointer ${activeCls}"
          title="Kliknutím seřadíte: vzestupně → sestupně → původní pořadí"
        >${escapeHtml(col.label)}${arrow}</button>
      </th>
    `;
  }).join('');
}

export function toggleAchievementSort(columnKey) {
  if (achSortKey !== columnKey) {
    achSortKey = columnKey;
    achSortDir = 'asc';
  } else if (achSortDir === 'asc') {
    achSortDir = 'desc';
  } else if (achSortDir === 'desc') {
    achSortKey = null;
    achSortDir = null;
  } else {
    achSortDir = 'asc';
  }

  renderAchievementsTable();
}

export function renderAchievementsTable() {
  const tbody = document.getElementById('achievements-table-body');
  if (!tbody) return;

  renderTableHeader();

  const query = (document.getElementById('ach-search-input')?.value || '').toLowerCase().trim();

  const totalHours = state.userGames.reduce((sum, g) => sum + Number(g.playtime_hours || 0), 0);
  const totalUnlocked = state.userGames.reduce((sum, g) => sum + Number(g.achievements_unlocked || 0), 0);
  const totalPlatinums = state.userGames.filter(g => g.is_platinum).length;

  document.getElementById('ach-stat-games').textContent = state.userGames.length;
  document.getElementById('ach-stat-unlocked').textContent = totalUnlocked;
  document.getElementById('ach-stat-platinums').textContent = totalPlatinums;
  document.getElementById('ach-stat-hours').textContent = `${totalHours.toFixed(1)} h`;

  let list = state.userGames.map((game, index) => ({ game, index }));
  if (query) {
    list = list.filter(({ game }) => String(game.name || '').toLowerCase().includes(query));
  }

  if (achSortKey && achSortDir) {
    const dir = achSortDir === 'asc' ? 1 : -1;

    list.sort((entryA, entryB) => {
      const a = entryA.game;
      const b = entryB.game;
      let cmp = 0;

      if (achSortKey === 'name') {
        cmp = String(a.name || '').localeCompare(String(b.name || ''), 'cs');
      } else if (achSortKey === 'hours') {
        cmp = Number(a.playtime_hours || 0) - Number(b.playtime_hours || 0);
      } else if (achSortKey === 'unlocked') {
        cmp = Number(a.achievements_unlocked || 0) - Number(b.achievements_unlocked || 0);
      } else if (achSortKey === 'last_ach') {
        cmp = getTimestamp(a.last_achievement_at) - getTimestamp(b.last_achievement_at);
      } else if (achSortKey === 'percent') {
        cmp = getPercent(a) - getPercent(b);
      } else if (achSortKey === 'status') {
        cmp = (a.is_platinum ? 1 : 0) - (b.is_platinum ? 1 : 0);
      }

      if (cmp !== 0) return cmp * dir;
      return entryA.index - entryB.index;
    });
  }

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-10 text-center text-xs text-slate-400">Žádné hry k zobrazení.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(({ game }) => {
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
