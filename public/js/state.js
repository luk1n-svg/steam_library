const SUPABASE_URL = 'https://vqrypafqzjlhtdidazpp.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZxcnlwYWZxempsaHRkaWRhenBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNTE3ODgsImV4cCI6MjExMjkyNzc4OH0.GvOmySurpCMBHgEuXPKcJ9p757LzFBoe6q-ujSs7g28';

export const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
});

export const state = {
  currentUser: null,
  userProfile: null,
  authMode: 'login',
  userGames: [],
  customLists: [],
  listItems: [],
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

export function estimateRemainingHours(game) {
  const unlocked = Number(game.achievements_unlocked || 0);
  const total = Number(game.achievements_total || 0);
  const hours = Number(game.playtime_hours || 0);

  if (game.is_platinum || total === 0 || unlocked >= total) {
    return { status: 'done', label: 'Hotovo', hours: 0 };
  }

  const ratio = unlocked / total;
  if (unlocked < 2 || ratio < 0.1 || hours <= 0) {
    return { status: 'low_data', label: 'Málo dat', hours: Infinity };
  }

  const remaining = total - unlocked;
  const avgHoursPerAch = hours / unlocked;
  const estimated = avgHoursPerAch * remaining * 1.15;

  const rounded = estimated < 10 ? estimated.toFixed(1) : Math.round(estimated);
  return {
    status: 'ok',
    label: `~${rounded} h`,
    hours: estimated
  };
}
