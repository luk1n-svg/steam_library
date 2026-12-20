import { supabaseClient, state, showToast } from './state.js';
import { ensureUserProfile } from './profile.js';
import { loadUserData } from './library.js';

let authInitPromise = null;
let lastInitializedUserId = null;

function isAppVisible() {
  const appScreen = document.getElementById('app-screen');
  return Boolean(appScreen && !appScreen.classList.contains('hidden'));
}

function readSessionFromStorage() {
  try {
    const raw = localStorage.getItem('steamvault-auth-token');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.user?.id && parsed?.access_token) {
      return parsed;
    }
    if (parsed?.currentSession?.user?.id) {
      return parsed.currentSession;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getActiveSession() {
  if (state.session?.user?.id) {
    return state.session;
  }

  const fromStorage = readSessionFromStorage();
  if (fromStorage?.user?.id) {
    state.session = fromStorage;
    if (!state.currentUser) {
      state.currentUser = fromStorage.user;
    }
    return fromStorage;
  }

  try {
    const sessionResult = await Promise.race([
      supabaseClient.auth.getSession(),
      new Promise(resolve => setTimeout(() => resolve({ data: { session: null } }), 1000))
    ]);
    const session = sessionResult?.data?.session || null;
    if (session?.user?.id) {
      state.session = session;
      if (!state.currentUser) {
        state.currentUser = session.user;
      }
      return session;
    }
  } catch {
    // Ignorujeme chybu a vrátíme uložený stav, pokud existuje
  }

  return state.session || null;
}

export function showAuthScreen() {
  lastInitializedUserId = null;
  state.session = null;
  state.currentUser = null;
  state.userProfile = null;
  document.getElementById('profile-modal')?.classList.add('hidden');
  document.getElementById('public-profile-modal')?.classList.add('hidden');
  document.getElementById('app-screen')?.classList.add('hidden');
  document.getElementById('auth-screen')?.classList.remove('hidden');
}

export async function initAuthenticatedUser(user, { force = false } = {}) {
  if (!user?.id) return;

  if (authInitPromise && lastInitializedUserId === user.id && !force) {
    return authInitPromise;
  }

  if (!force && lastInitializedUserId === user.id && isAppVisible() && state.userGames?.length > 0) {
    return;
  }

  lastInitializedUserId = user.id;

  authInitPromise = (async () => {
    try {
      state.currentUser = user;
      document.getElementById('auth-screen')?.classList.add('hidden');
      document.getElementById('app-screen')?.classList.remove('hidden');

      if (typeof ensureUserProfile === 'function') {
        await ensureUserProfile(user);
      }

      const savedSteamUrl = localStorage.getItem(`steam_url_${user.id}`);
      if (savedSteamUrl) {
        const desktopInput = document.getElementById('steam-url-input');
        const mobileInput = document.getElementById('steam-url-input-mobile');
        if (desktopInput) desktopInput.value = savedSteamUrl;
        if (mobileInput) mobileInput.value = savedSteamUrl;
      }

      await loadUserData();
    } catch (err) {
      lastInitializedUserId = null;
      throw err;
    } finally {
      authInitPromise = null;
    }
  })();

  return authInitPromise;
}

export function switchAuthTab(mode) {
  state.authMode = mode;
  const loginTab = document.getElementById('tab-login');
  const regTab = document.getElementById('tab-register');
  const userField = document.getElementById('username-field');
  const submitBtn = document.getElementById('auth-submit-btn');

  if (mode === 'login') {
    if (loginTab) loginTab.className = 'py-2 text-sm font-semibold rounded-lg bg-steam-card text-white shadow transition';
    if (regTab) regTab.className = 'py-2 text-sm font-semibold rounded-lg text-slate-400 hover:text-white transition';
    userField?.classList.add('hidden');
    if (submitBtn) submitBtn.textContent = 'Přihlásit se do knihovny';
  } else {
    if (regTab) regTab.className = 'py-2 text-sm font-semibold rounded-lg bg-steam-card text-white shadow transition';
    if (loginTab) loginTab.className = 'py-2 text-sm font-semibold rounded-lg text-slate-400 hover:text-white transition';
    userField?.classList.remove('hidden');
    if (submitBtn) submitBtn.textContent = 'Vytvořit účet a vstoupit';
  }
}

export async function handleAuthSubmit(e) {
  e.preventDefault();
  const email = document.getElementById('auth-email')?.value.trim() || '';
  const password = document.getElementById('auth-password')?.value || '';
  const username = document.getElementById('auth-username')?.value.trim() || '';
  const btn = document.getElementById('auth-submit-btn');

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Zpracovávám...';
  }

  try {
    if (state.authMode === 'register') {
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: { data: { username: username || email.split('@')[0] } }
      });
      if (error) throw error;
      if (data.session?.user) {
        state.session = data.session;
        showToast('Účet vytvořen! Vítej ve SteamVault.', 'success');
        await initAuthenticatedUser(data.session.user, { force: true });
      } else {
        showToast('Registrace proběhla! Zkontroluj e-mail pro potvrzení účtu.', 'success');
      }
    } else {
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (data?.session?.user) {
        state.session = data.session;
        showToast('Úspěšně přihlášeno.', 'success');
        await initAuthenticatedUser(data.session.user, { force: true });
      }
    }
  } catch (err) {
    showToast(err.message || 'Chyba při přihlašování.', 'error');
  } finally {
    if (btn) btn.disabled = false;
    switchAuthTab(state.authMode || 'login');
  }
}

export async function handleLogout() {
  try {
    await Promise.race([
      supabaseClient.auth.signOut(),
      new Promise(resolve => setTimeout(resolve, 1000))
    ]);
  } catch {
    // Pokračujeme v lokálním odhlášení i když signOut doběhne se zpožděním
  }
  localStorage.removeItem('steamvault-auth-token');
  showAuthScreen();
  showToast('Byl jsi odhlášen.', 'info');
}

export async function initAuth() {
  const session = await getActiveSession();
  if (session?.user) {
    state.session = session;
    if (!isAppVisible() || lastInitializedUserId !== session.user.id) {
      await initAuthenticatedUser(session.user);
    }
  } else {
    showAuthScreen();
  }
}

export function initAuthListeners() {
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    if (event === 'SIGNED_OUT') {
      state.userGames = [];
      state.customLists = [];
      state.listItems = [];
      showAuthScreen();
      return;
    }

    if (session?.user) {
      state.session = session;
      if (!isAppVisible() || lastInitializedUserId !== session.user.id) {
        await initAuthenticatedUser(session.user);
      }
    }
  });

  void initAuth();
}

export function openProfileModal() {
  document.getElementById('profile-modal')?.classList.remove('hidden');
}

export function closeProfileModal() {
  document.getElementById('profile-modal')?.classList.add('hidden');
}

export function toggleProfileEdit() {
  document.getElementById('profile-edit-form')?.classList.toggle('hidden');
}

export async function handleSaveProfile(e) {
  e.preventDefault();
  if (!state.currentUser) return;
  const username = document.getElementById('edit-profile-username')?.value.trim();
  const avatar_url = document.getElementById('edit-profile-avatar')?.value.trim() || null;
  const banner_url = document.getElementById('edit-profile-banner')?.value.trim() || null;
  const bio = document.getElementById('edit-profile-bio')?.value.trim() || null;

  const { error } = await supabaseClient
    .from('profiles')
    .update({ username, avatar_url, banner_url, bio })
    .eq('id', state.currentUser.id);

  if (error) {
    showToast('Chyba při ukládání profilu: ' + error.message, 'error');
    return;
  }

  showToast('Profil uložen.', 'success');
  toggleProfileEdit();
}
