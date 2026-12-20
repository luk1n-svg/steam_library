import { initAuth, switchAuthTab, handleAuthSubmit, handleLogout } from './auth.js';
import {
  loadUserData,
  handleSteamImport,
  togglePlatinum,
  openNoteModal,
  closeNoteModal,
  handleSaveGameNote,
  openNewListModal,
  closeNewListModal,
  selectListColor,
  handleCreateList,
  deleteCustomList,
  openAssignModal,
  closeAssignModal,
  toggleGameInList,
  selectFilter,
  renderGames
} from './library.js';
import { renderAchievementsTable } from './achievements.js';
import { renderReplayView } from './replay.js';
import './state.js';

let authMod = {};
let partyMod = {};

function bindFallbackGlobals() {
  const noop = (name) => () => console.warn(`Funkce ${name} není v modulu exportována.`);

  window.switchAuthTab = authMod.switchAuthTab || switchAuthTab;
  window.handleAuthSubmit = authMod.handleAuthSubmit || handleAuthSubmit;
  window.handleLogout = authMod.handleLogout || handleLogout;

  window.openProfileModal = authMod.openProfileModal || noop('openProfileModal');
  window.closeProfileModal = authMod.closeProfileModal || (() => document.getElementById('profile-modal')?.classList.add('hidden'));
  window.toggleProfileEdit = authMod.toggleProfileEdit || noop('toggleProfileEdit');
  window.handleSaveProfile = authMod.handleSaveProfile || noop('handleSaveProfile');
  window.openPublicProfileModal = authMod.openPublicProfileModal || noop('openPublicProfileModal');
  window.closePublicProfileModal = authMod.closePublicProfileModal || (() => document.getElementById('public-profile-modal')?.classList.add('hidden'));

  window.handleCreateParty = partyMod.handleCreateParty || noop('handleCreateParty');
  window.selectParty = partyMod.selectParty || noop('selectParty');
  window.handleSearchPlayers = partyMod.handleSearchPlayers || noop('handleSearchPlayers');
  window.handleInvitePlayer = partyMod.handleInvitePlayer || noop('handleInvitePlayer');
  window.handleCreateSharedList = partyMod.handleCreateSharedList || noop('handleCreateSharedList');
  window.selectSharedList = partyMod.selectSharedList || noop('selectSharedList');
  window.handleAddGameToSharedList = partyMod.handleAddGameToSharedList || noop('handleAddGameToSharedList');
  window.handleUpdateSharedItem = partyMod.handleUpdateSharedItem || noop('handleUpdateSharedItem');
  window.handleDeleteSharedItem = partyMod.handleDeleteSharedItem || noop('handleDeleteSharedItem');
}

export function switchPage(pageName) {
  const libView = document.getElementById('library-view');
  const achView = document.getElementById('achievements-view');
  const partyView = document.getElementById('party-view');
  const replayView = document.getElementById('replay-view');

  const tabLib = document.getElementById('page-tab-library');
  const tabAch = document.getElementById('page-tab-achievements');
  const tabParty = document.getElementById('page-tab-party');
  const tabReplay = document.getElementById('page-tab-replay');

  const activeCls = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-steam-card text-white shadow transition cursor-pointer flex items-center gap-1.5';
  const inactiveCls = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer flex items-center gap-1.5';

  libView?.classList.add('hidden');
  achView?.classList.add('hidden');
  partyView?.classList.add('hidden');
  replayView?.classList.add('hidden');

  if (tabLib) tabLib.className = inactiveCls;
  if (tabAch) tabAch.className = inactiveCls;
  if (tabParty) tabParty.className = inactiveCls;
  if (tabReplay) tabReplay.className = inactiveCls;

  if (pageName === 'achievements') {
    achView?.classList.remove('hidden');
    if (tabAch) tabAch.className = activeCls;
    renderAchievementsTable();
  } else if (pageName === 'party') {
    partyView?.classList.remove('hidden');
    if (tabParty) tabParty.className = activeCls;
    partyMod.loadPartiesAndWorkspace?.();
  } else if (pageName === 'replay') {
    replayView?.classList.remove('hidden');
    if (tabReplay) tabReplay.className = activeCls;
    renderReplayView();
  } else {
    libView?.classList.remove('hidden');
    if (tabLib) tabLib.className = activeCls;
  }
}

export function goHome() {
  switchPage('library');
  selectFilter('all');
  const searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.value = '';
  renderGames();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Library & navigace
window.handleSteamImport = handleSteamImport;
window.togglePlatinum = togglePlatinum;
window.openNoteModal = openNoteModal;
window.closeNoteModal = closeNoteModal;
window.handleSaveGameNote = handleSaveGameNote;
window.openNewListModal = openNewListModal;
window.closeNewListModal = closeNewListModal;
window.selectListColor = selectListColor;
window.handleCreateList = handleCreateList;
window.deleteCustomList = deleteCustomList;
window.openAssignModal = openAssignModal;
window.closeAssignModal = closeAssignModal;
window.toggleGameInList = toggleGameInList;
window.selectFilter = selectFilter;
window.renderGames = renderGames;
window.renderAchievementsTable = renderAchievementsTable;
window.switchPage = switchPage;
window.goHome = goHome;

bindFallbackGlobals();

window.addEventListener('DOMContentLoaded', async () => {
  try {
    authMod = await import('./auth.js');
  } catch (e) {
    console.warn('Nepodařilo se načíst auth.js:', e);
  }
  try {
    partyMod = await import('./party.js');
  } catch (e) {
    console.warn('Nepodařilo se načíst party.js:', e);
  }

  bindFallbackGlobals();

  const startAuth = authMod.initAuth || initAuth;
  await startAuth();

  const appScreen = document.getElementById('app-screen');
  if (appScreen && !appScreen.classList.contains('hidden')) {
    loadUserData();
  }
});
