import { supabaseClient, state, showToast } from './state.js';
import { ensureUserProfile } from './profile.js';
import { loadUserData } from './library.js';

export async function getActiveSession() {
  const { data: { session }, error } = await supabaseClient.auth.getSession();
  if (error) {
    return state.session || null;
  }
  if (session?.user) {
    state.session = session;
    state.currentUser = session.user;
  }
  return session || state.session || null;
}

export function showAuthScreen() {
  state.session = null;
  state.currentUser = null;
  state.userProfile = null;
  document.getElementById('profile-modal')?.classList.add('hidden');
  document.getElementById('public-profile-modal')?.classList.add('hidden');
  document.getElementById('app-screen')?.classList.add('hidden');
  document.getElementById('auth-screen')?.classList.remove('hidden');
}

export async function initAuthenticatedUser(user) {
  state.currentUser = user;
  document.getElementById('auth-screen')?.classList.add('hidden');
  document.getElementById('app-screen')?.classList.remove('hidden');

  await ensureUserProfile(user);

  const savedSteamUrl = localStorage.getItem(`steam_url_${user.id}`);
  if (savedSteamUrl) {
    const desktopInput = document.getElementById('steam-url-input');
    const mobileInput = document.getElementById('steam-url-input-mobile');
    if (desktopInput) desktopInput.value = savedSteamUrl;
    if (mobileInput) mobileInput.value = savedSteamUrl;
  }

  await loadUserData();
}

export function switchAuthTab(mode) {
  state.authMode = mode;
  const loginTab = document.getElementById('tab-login');
  const regTab = document.getElementById('tab-register');
  const userField = document.getElementById('username-field');
  const submitBtn = document.getElementById('auth-submit-btn');

  if (mode === 'login') {
    loginTab.className = 'py-2 text-sm font-semibold rounded-lg bg-steam-card text-white shadow transition';
    regTab.className = 'py-2 text-sm font-semibold rounded-lg text-slate-400 hover:text-white transition';
    userField.classList.add('hidden');
    submitBtn.textContent = 'Přihlásit se do knihovny';
  } else {
    regTab.className = 'py-2 text-sm font-semibold rounded-lg bg-steam-card text-white shadow transition';
    loginTab.className = 'py-2 text-sm font-semibold rounded-lg text-slate-400 hover:text-white transition';
    userField.classList.remove('hidden');
    submitBtn.textContent = 'Vytvořit účet a vstoupit';
  }
}

export async function handleAuthSubmit(e) {
  e.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const username = document.getElementById('auth-username').value.trim();
  const btn = document.getElementById('auth-submit-btn');

  btn.disabled = true;
  btn.textContent = 'Zpracovávám...';

  try {
    if (state.authMode === 'register') {
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: { data: { username: username || email.split('@')[0] } }
      });
      if (error) throw error;
      if (data.session) {
        state.session = data.session;
        state.currentUser = data.session.user;
        await initAuthenticatedUser(data.session.user);
        showToast('Účet vytvořen! Vítej ve SteamVault.', 'success');
      } else {
        showToast('Registrace proběhla! Zkontroluj e-mail pro potvrzení účtu.', 'success');
      }
    } else {
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (data?.session?.user) {
        state.session = data.session;
        state.currentUser = data.session.user;
        await initAuthenticatedUser(data.session.user);
      }
      showToast('Úspěšně přihlášeno.', 'success');
    }
  } catch (err) {
    showToast(err.message || 'Chyba při přihlašování.', 'error');
  } finally {
    btn.disabled = false;
    switchAuthTab(state.authMode);
  }
}

export async function handleLogout() {
  const { error } = await supabaseClient.auth.signOut();
  if (error) {
    showToast('Chyba při odhlašování: ' + error.message, 'error');
    return;
  }
  state.session = null;
  state.currentUser = null;
  state.userProfile = null;
  state.userGames = [];
  state.customLists = [];
  state.listItems = [];
  showAuthScreen();
  showToast('Byl jsi odhlášen.', 'info');
}

export function initAuthListeners() {
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    if (event === 'SIGNED_OUT') {
      showAuthScreen();
      return;
    }

    if (session?.user) {
      state.session = session;
      if (!state.currentUser || state.currentUser.id !== session.user.id) {
        await initAuthenticatedUser(session.user);
      }
    }
  });

  (async function initAuth() {
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (session?.user) {
      state.session = session;
      await initAuthenticatedUser(session.user);
    } else {
      showAuthScreen();
    }
  })();
}
