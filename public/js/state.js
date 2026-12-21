const SUPABASE_URL = 'https://vqrypafqzjlhtdidazpp.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZxcnlwYWZxempsaHRkaWRhenBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNTE3ODgsImV4cCI6MjExMjkyNzc4OH0.GvOmySurpCMBHgEuXPKcJ9p757LzFBoe6q-ujSs7g28';

// Zamezí nekonečnému čekání getSession() / dotazů na zaseknutý Web Lock
const noOpLock = async (_name, _acquireTimeout, fn) => {
  return await fn();
};

export const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storage: window.localStorage,
    storageKey: 'steamvault-auth-token',
    lock: noOpLock
  }
});

// Diagnostika: vypíše do konzole každou změnu přihlášení
supabaseClient.auth.onAuthStateChange((event, session) => {
  console.log('[Auth]', event, session ? `Přihlášen (${session.user.email})` : 'Bez session');
});

export const state = {
  currentUser: null,
  userProfile: null,
  authMode: 'login',
  userGames: [],
  customLists: [],
  listItems: [],
  aiEstimates: {},
  aiEstimateMeta: {},
  pendingAiAppIds: new Set(),
  activeFilter: 'all',
  selectedColor: '#38bdf8',
  activeAssignAppId: null,
  activeNoteAppId: null
};

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  const colors = {
    success: 'bg-emerald-950/95 border-emerald-500/50 text-emerald-200',
    error: 'bg-rose-950/95 border-rose-500/50 text-rose-200',
    info: 'bg-steam-card/95 border-sky-500/50 text-sky-200'
  };
  toast.className = `px-4 py-3 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-md transition-all ${colors[type] || colors.info}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

export function handleImgError(img, appId, gameName, isSmall = false) {
  const step = Number(img.dataset.step || 0);
  const fallbacks = isSmall
    ? [
        `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`,
        `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`,
        `https://placehold.co/120x56/182032/38bdf8?text=🎮`
      ]
    : [
        `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`,
        `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/capsule_616x353.jpg`,
        `https://placehold.co/460x215/121826/38bdf8?text=${encodeURIComponent(gameName)}`
      ];

  if (step < fallbacks.length) {
    img.dataset.step = step + 1;
    img.src = fallbacks[step];
  }
}

export async function loadAiEstimates() {
  const { data, error } = await supabaseClient
    .from('game_ai_estimates')
    .select('app_id, completionist_hours');

  if (!error && data) {
    state.aiEstimates = {};
    data.forEach(row => {
      const val = Number(row.completionist_hours);
      if (Number.isFinite(val) && val > 0) {
        state.aiEstimates[row.app_id] = val;
      }
    });
  }
}

export async function fetchAiEstimateForGame(appId, gameName, { force = false } = {}) {
  if (!force && state.aiEstimates && Number(state.aiEstimates[appId]) > 0) {
    return Number(state.aiEstimates[appId]);
  }

  state.pendingAiAppIds = state.pendingAiAppIds || new Set();
  if (state.pendingAiAppIds.has(appId)) {
    return null;
  }

  state.pendingAiAppIds.add(appId);
  const query = `"${gameName}" completionist howlongtobeat OR platinum trophy guide hours`;

  try {
    const res = await fetch('/api/estimate-platinum', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId, gameName, query, force })
    });

    if (!res.ok) return null;
    const data = await res.json();
    const hours = Number(data?.hours ?? data?.completionist_hours ?? data?.hours_100);
    if (!Number.isFinite(hours) || hours <= 0) return null;

    state.aiEstimates = state.aiEstimates || {};
    state.aiEstimates[appId] = hours;

    state.aiEstimateMeta = state.aiEstimateMeta || {};
    state.aiEstimateMeta[appId] = {
      source: data?.source || '',
      rangeFound: data?.range_found || '',
      note: data?.note || ''
    };

    await supabaseClient.from('game_ai_estimates').upsert(
      {
        app_id: appId,
        game_name: gameName,
        completionist_hours: hours
      },
      { onConflict: 'app_id' }
    );

    return hours;
  } finally {
    state.pendingAiAppIds.delete(appId);
  }
}

export async function prefetchAiEstimates(games, { concurrency = 3, onProgress } = {}) {
  const queue = (games || []).filter(
    g => g && !g.is_platinum && !state.aiEstimates?.[g.app_id] && !state.pendingAiAppIds?.has(g.app_id)
  );
  if (queue.length === 0) return;

  let index = 0;
  async function worker() {
    while (index < queue.length) {
      const game = queue[index++];
      const hours = await fetchAiEstimateForGame(game.app_id, game.name).catch(() => null);
      if (hours && typeof onProgress === 'function') {
        onProgress(game, hours);
      }
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, queue.length) }, () => worker());
  await Promise.all(runners);
}

export function estimateRemainingHours(game) {
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  const played = Number(game.playtime_hours || 0);

  if (game.is_platinum || (total > 0 && unlocked >= total)) {
    return { status: 'done', label: 'Hotovo', hours: 0, source: 'done' };
  }

  // 1. Primárně AI odhad (funguje i při 0 hodinách a 0 achievementech)
  const aiTotal = Number(state.aiEstimates?.[game.app_id] || 0);
  if (Number.isFinite(aiTotal) && aiTotal > 0) {
    const remaining = Math.max(0.5, aiTotal - played);
    const rounded = remaining < 10 ? remaining.toFixed(1) : Math.round(remaining);
    const meta = state.aiEstimateMeta?.[game.app_id] || {};
    return {
      status: 'ok',
      label: `~${rounded} h`,
      hours: remaining,
      totalAi: aiTotal,
      source: 'ai',
      aiSource: meta.source || '',
      rangeFound: meta.rangeFound || '',
      aiNote: meta.note || ''
    };
  }

  // 2. Záloha podle vlastního tempa, pokud už je něco odehráno a odemčeno
  const ratio = total > 0 ? unlocked / total : 0;
  if (unlocked >= 2 && ratio >= 0.1 && played > 0) {
    const remaining = (played / unlocked) * (total - unlocked) * 1.15;
    const rounded = remaining < 10 ? remaining.toFixed(1) : Math.round(remaining);
    return { status: 'ok', label: `~${rounded} h`, hours: remaining, source: 'linear' };
  }

  if (state.pendingAiAppIds?.has(game.app_id)) {
    return { status: 'loading', label: 'Načítám AI...', hours: Infinity, source: 'ai_pending' };
  }

  return { status: 'low_data', label: 'Bez odhadu', hours: Infinity, source: 'none' };
}
