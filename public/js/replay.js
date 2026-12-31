import { supabaseClient, state, escapeHtml, showToast } from './state.js';
import { getActiveSession } from './auth.js';

const MIN_YEAR = 2010;
const MAX_YEAR = new Date().getFullYear();

let selectedYear = String(MAX_YEAR);
let focusedAppId = null;
let unlocksByAppId = new Map(); // app_id -> Array<ISO string | number>

function populateYearSelect() {
  const select = document.getElementById('replay-year-select');
  if (!select) return;

  const years = [];
  for (let y = MAX_YEAR; y >= MIN_YEAR; y--) years.push(y);

  select.innerHTML = years
    .map(y => `<option value="${y}" ${String(y) === String(selectedYear) ? 'selected' : ''}>${y}</option>`)
    .join('');
}

function normalizeTimestamp(val) {
  if (!val) return null;
  if (typeof val === 'number') {
    // Steam Unix timestamp v sekundách vs. milisekundy
    const ms = val < 1e12 ? val * 1000 : val;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getGameUnlockDates(game) {
  const appId = Number(game.app_id);
  const rawList = [
    ...(unlocksByAppId.get(appId) || []),
    ...(Array.isArray(state.achievementUnlocksByAppId?.[appId]) ? state.achievementUnlocksByAppId[appId] : []),
    ...(Array.isArray(game.unlock_timestamps) ? game.unlock_timestamps : []),
    ...(Array.isArray(game.achievement_unlock_times) ? game.achievement_unlock_times : [])
  ];

  const dates = rawList
    .map(normalizeTimestamp)
    .filter(Boolean);

  return dates;
}

function getGameYearStats(game, year) {
  const dates = getGameUnlockDates(game);
  const hrs = Number(game.playtime_hours || 0);
  const totalAch = Number(game.achievements_total ?? game.achievements_unlocked ?? 0);
  const unlockedAch = Number(game.achievements_unlocked || 0);
  const isPlatinum = Boolean(game.is_platinum) || (totalAch > 0 && unlockedAch >= totalAch);

  let yearUnlocks = 0;
  let lastUnlockInYear = null;
  let usedFallback = false;

  if (dates.length > 0) {
    for (const d of dates) {
      if (d.getFullYear() === year) {
        yearUnlocks += 1;
        if (!lastUnlockInYear || d > lastUnlockInYear) lastUnlockInYear = d;
      }
    }
  } else {
    const fallbackDate = normalizeTimestamp(game.last_achievement_at);
    if (fallbackDate && fallbackDate.getFullYear() === year && unlockedAch > 0) {
      yearUnlocks = 1;
      lastUnlockInYear = fallbackDate;
      usedFallback = true;
    }
  }

  const allSortedDates = [...dates].sort((a, b) => b - a);
  const latestAchievementDate =
    allSortedDates[0] || normalizeTimestamp(game.last_achievement_at) || null;

  const earnedPlatinumInYear =
    isPlatinum &&
    latestAchievementDate !== null &&
    latestAchievementDate.getFullYear() === year;

  return {
    appId: Number(game.app_id),
    name: game.name || `App ${game.app_id}`,
    hours: hrs,
    unlockedAch,
    totalAch,
    isPlatinum,
    yearUnlocks,
    usedFallback,
    lastUnlockInYear,
    latestAchievementDate,
    earnedPlatinumInYear
  };
}

async function loadUnlockTimestampsForGames(games) {
  const appIds = games.map(g => Number(g.app_id)).filter(Boolean);
  unlocksByAppId = new Map();
  if (appIds.length === 0) return;

  const session = await getActiveSession();
  const userId = session?.user?.id || state.currentUser?.id;
  if (!userId) return;

  const chunkSize = 150;
  for (let i = 0; i < appIds.length; i += chunkSize) {
    const chunk = appIds.slice(i, i + chunkSize);
    const { data, error } = await supabaseClient
      .from('game_achievement_unlocks')
      .select('app_id, unlocked_at')
      .eq('user_id', userId)
      .in('app_id', chunk)
      .not('unlocked_at', 'is', null);

    if (error) break;

    for (const row of data || []) {
      const id = Number(row.app_id);
      if (!unlocksByAppId.has(id)) unlocksByAppId.set(id, []);
      unlocksByAppId.get(id).push(row.unlocked_at);
    }
  }
}

export async function syncReplayAchievementDates() {
  const session = await getActiveSession();
  if (!session?.user) {
    showToast('Přihlášení vypršelo. Přihlas se prosím znovu.', 'error');
    return;
  }

  const btn = document.getElementById('replay-sync-unlocks-btn');
  const targets = state.userGames
    .filter(g => Number(g.achievements_unlocked || 0) > 0)
    .sort((a, b) => Number(b.achievements_unlocked || 0) - Number(a.achievements_unlocked || 0))
    .slice(0, 50);

  if (targets.length === 0) {
    showToast('V knihovně nejsou žádné hry se splněnými achievementy.', 'info');
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = `Načítám (0/${targets.length})...`;
  }

  try {
    let savedRows = 0;
    for (let i = 0; i < targets.length; i++) {
      const game = targets[i];
      const res = await fetch(`/api/steam-achievements?appId=${encodeURIComponent(game.app_id)}`);
      if (!res.ok) continue;

      const payload = await res.json();
      const rawAch = Array.isArray(payload.achievements)
        ? payload.achievements
        : (Array.isArray(payload.playerstats?.achievements) ? payload.playerstats.achievements : []);

      const rows = rawAch
        .filter(a => Number(a.achieved ?? (a.unlocked ? 1 : 0)) === 1 && (a.unlocktime || a.unlocked_at))
        .map(a => {
          const dt = normalizeTimestamp(a.unlocktime || a.unlocked_at);
          if (!dt) return null;
          return {
            user_id: session.user.id,
            app_id: Number(game.app_id),
            api_name: String(a.apiname || a.api_name || a.name || ''),
            unlocked_at: dt.toISOString()
          };
        })
        .filter(Boolean);

      if (rows.length > 0) {
        const { error } = await supabaseClient
          .from('game_achievement_unlocks')
          .upsert(rows, { onConflict: 'user_id,app_id,api_name' });
        if (!error) savedRows += rows.length;
      }

      if (btn) btn.textContent = `Načítám (${i + 1}/${targets.length})...`;
    }

    showToast(`Načteno ${savedRows} časů odemčení achievementů.`, 'success');
    await renderReplayView();
  } catch (err) {
    showToast('Chyba při načítání achievementů: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '↻ Načíst data achievementů';
    }
  }
}

function renderLargeBarChart(rows) {
  const container = document.getElementById('replay-bar-chart');
  if (!container) return;

  if (rows.length === 0) {
    container.innerHTML = '<div class="py-12 text-center text-xs text-slate-400">Pro zvolený rok nejsou žádné hry s odemčeným achievementem.</div>';
    return;
  }

  const chartRows = rows.slice(0, 20);
  const barWidth = 44;
  const gap = 18;
  const leftPad = 46;
  const topPad = 24;
  const bottomPad = 86;
  const plotHeight = 260;
  const svgWidth = Math.max(640, leftPad + chartRows.length * (barWidth + gap) + 20);
  const svgHeight = topPad + plotHeight + bottomPad;

  const maxVal = Math.max(1, ...chartRows.map(r => r.yearUnlocks));

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map(ratio => {
    const y = topPad + plotHeight * (1 - ratio);
    const val = Math.round(maxVal * ratio);
    return `
      <line x1="${leftPad}" y1="${y}" x2="${svgWidth - 10}" y2="${y}" stroke="#263147" stroke-dasharray="4 4" stroke-width="1" />
      <text x="${leftPad - 8}" y="${y + 4}" text-anchor="end" fill="#94a3b8" font-size="11">${val}</text>
    `;
  }).join('');

  const bars = chartRows.map((row, idx) => {
    const h = Math.max(4, Math.round((row.yearUnlocks / maxVal) * plotHeight));
    const x = leftPad + idx * (barWidth + gap);
    const y = topPad + plotHeight - h;
    const isFocused = focusedAppId === row.appId;
    const fill = isFocused ? '#fbbf24' : (row.isPlatinum ? '#34d399' : '#38bdf8');
    const opacity = focusedAppId && !isFocused ? '0.45' : '1';
    const shortLabel = row.name.length > 14 ? `${row.name.slice(0, 13)}…` : row.name;
    const valueLabel = row.usedFallback ? `~${row.yearUnlocks}` : String(row.yearUnlocks);

    return `
      <g class="cursor-pointer" opacity="${opacity}" onclick="focusReplayGame(${row.appId})">
        <title>${escapeHtml(row.name)} — ${row.yearUnlocks} ach. v roce, ${row.hours.toFixed(1)} h</title>
        <rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="6" fill="${fill}" />
        <text x="${x + barWidth / 2}" y="${y - 6}" text-anchor="middle" fill="#e2e8f0" font-size="11" font-weight="700">${valueLabel}</text>
        <text x="${x + barWidth / 2}" y="${topPad + plotHeight + 16}" text-anchor="end" transform="rotate(-32 ${x + barWidth / 2} ${topPad + plotHeight + 16})" fill="#cbd5e1" font-size="11">${escapeHtml(shortLabel)}</text>
      </g>
    `;
  }).join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${svgWidth} ${svgHeight}" class="w-full min-w-[640px] h-[380px] select-none">
      ${gridLines}
      <line x1="${leftPad}" y1="${topPad + plotHeight}" x2="${svgWidth - 10}" y2="${topPad + plotHeight}" stroke="#334155" stroke-width="1.5" />
      ${bars}
    </svg>
  `;
}

function formatDateCs(dateObj) {
  if (!dateObj || Number.isNaN(dateObj.getTime())) return '—';
  return dateObj.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
}

export async function renderReplayView() {
  if (!state.currentUser) return;
  populateYearSelect();
  await loadUnlockTimestampsForGames(state.userGames);

  const year = Number(selectedYear);
  const allStats = state.userGames.map(g => getGameYearStats(g, year));

  const yearGames = allStats
    .filter(s => s.yearUnlocks > 0)
    .sort((a, b) => b.yearUnlocks - a.yearUnlocks || b.hours - a.hours);

  const yearPlatinums = allStats
    .filter(s => s.earnedPlatinumInYear)
    .sort((a, b) => (b.latestAchievementDate?.getTime() || 0) - (a.latestAchievementDate?.getTime() || 0));

  const totalYearAch = yearGames.reduce((sum, g) => sum + g.yearUnlocks, 0);
  const totalHours = yearGames.reduce((sum, g) => sum + g.hours, 0);
  const platHours = yearPlatinums.reduce((sum, g) => sum + g.hours, 0);
  const fallbackCount = yearGames.filter(g => g.usedFallback).length;

  const subtitleEl = document.getElementById('replay-year-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = fallbackCount > 0
      ? `Přehled pro rok ${year} — u ${fallbackCount} her zatím chybí detailní časy (zobrazen jen poslední ach., klikni na „Načíst data achievementů“)`
      : `Přehled pro rok ${year} — součet všech achievementů získaných v daném roce`;
  }

  document.getElementById('replay-kpi-games').textContent = yearGames.length;
  document.getElementById('replay-kpi-year-ach').textContent = totalYearAch;
  document.getElementById('replay-kpi-hours').textContent = `${totalHours.toFixed(1)} h`;
  document.getElementById('replay-kpi-platinums').textContent = yearPlatinums.length;

  renderLargeBarChart(yearGames);

  const focusBtn = document.getElementById('replay-clear-game-focus-btn');
  if (focusBtn) focusBtn.classList.toggle('hidden', focusedAppId === null);

  const tableRows = focusedAppId !== null
    ? yearGames.filter(g => g.appId === focusedAppId)
    : yearGames;

  const badge = document.getElementById('replay-games-count-badge');
  if (badge) badge.textContent = `${tableRows.length} her`;

  const gamesBody = document.getElementById('replay-games-table-body');
  if (gamesBody) {
    if (tableRows.length === 0) {
      gamesBody.innerHTML = '<tr><td colspan="5" class="py-8 px-4 text-center text-xs text-slate-400">V tomto roce nebyly zaznamenány žádné achievementy.</td></tr>';
    } else {
      gamesBody.innerHTML = tableRows.map(g => `
        <tr class="hover:bg-steam-hover/50 transition ${g.appId === focusedAppId ? 'bg-amber-500/10' : ''}">
          <td class="py-3 px-4 font-semibold text-white">
            ${escapeHtml(g.name)}
            ${g.isPlatinum ? '<span class="ml-2 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">100 %</span>' : ''}
            ${g.usedFallback ? '<span class="ml-2 text-[10px] px-2 py-0.5 rounded-full bg-slate-700/70 text-slate-300">jen datum posledního</span>' : ''}
          </td>
          <td class="py-3 px-4 text-center font-mono text-sky-400 font-bold">${g.usedFallback ? '~' : '+'}${g.yearUnlocks}</td>
          <td class="py-3 px-4 text-center font-mono text-slate-300">${g.unlockedAch} / ${g.totalAch || '?'}</td>
          <td class="py-3 px-4 text-right font-mono text-emerald-400">${g.hours.toFixed(1)} h</td>
          <td class="py-3 px-4 text-right text-slate-400">${formatDateCs(g.lastUnlockInYear || g.latestAchievementDate)}</td>
        </tr>
      `).join('');
    }
  }

  const platYearLabel = document.getElementById('replay-plat-year-label');
  if (platYearLabel) platYearLabel.textContent = String(year);

  const platSummary = document.getElementById('replay-plat-summary');
  if (platSummary) {
    platSummary.textContent = `${yearPlatinums.length} platin • ${platHours.toFixed(1)} h celkem`;
  }

  const platBody = document.getElementById('replay-platinums-table-body');
  if (platBody) {
    if (yearPlatinums.length === 0) {
      platBody.innerHTML = `<tr><td colspan="4" class="py-8 px-4 text-center text-xs text-slate-400">V roce ${year} nemáš evidovanou žádnou platinu (100 %).</td></tr>`;
    } else {
      platBody.innerHTML = yearPlatinums.map(g => `
        <tr class="hover:bg-steam-hover/50 transition">
          <td class="py-3 px-4 font-semibold text-amber-200">🏆 ${escapeHtml(g.name)}</td>
          <td class="py-3 px-4 text-center font-mono text-slate-300">${g.unlockedAch} / ${g.totalAch || g.unlockedAch}</td>
          <td class="py-3 px-4 text-right font-mono text-emerald-400">${g.hours.toFixed(1)} h</td>
          <td class="py-3 px-4 text-right text-slate-300">${formatDateCs(g.latestAchievementDate)}</td>
        </tr>
      `).join('');
    }
  }
}

export function setReplayYear(year) {
  selectedYear = String(year);
  focusedAppId = null;
  renderReplayView();
}

export function focusReplayGame(appId) {
  focusedAppId = focusedAppId === Number(appId) ? null : Number(appId);
  renderReplayView();
}

export function clearReplayFocusedGame() {
  focusedAppId = null;
  renderReplayView();
}

window.setReplayYear = setReplayYear;
window.focusReplayGame = focusReplayGame;
window.clearReplayFocusedGame = clearReplayFocusedGame;
window.syncReplayAchievementDates = syncReplayAchievementDates;
