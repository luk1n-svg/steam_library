import { handleImgError } from './state.js';
import { switchAuthTab, handleAuthSubmit, handleLogout, initAuthListeners } from './auth.js';
import { openProfileModal, closeProfileModal, toggleProfileEdit, handleSaveProfile } from './profile.js';
import { renderAchievementsTable } from './achievements.js';
import {
  loadPartiesData,
  selectParty,
  handleCreateParty,
  handleSearchPlayers,
  addPlayerToParty,
  openPublicProfileModal,
  closePublicProfileModal,
  handleCreateSharedList,
  selectSharedList,
  handleAddGameToSharedList,
  updateSharedGameField,
  removeSharedGame
} from './party.js';
import {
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

export function switchPage(page) {
  const libView = document.getElementById('library-view');
  const achView = document.getElementById('achievements-view');
  const partyView = document.getElementById('party-view');

  const tabLib = document.getElementById('page-tab-library');
  const tabAch = document.getElementById('page-tab-achievements');
  const tabParty = document.getElementById('page-tab-party');

  const activeTabClass = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-steam-card text-white shadow transition cursor-pointer flex items-center gap-1.5';
  const inactiveTabClass = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer flex items-center gap-1.5';

  libView.classList.add('hidden');
  achView.classList.add('hidden');
  partyView.classList.add('hidden');

  tabLib.className = inactiveTabClass;
  tabAch.className = inactiveTabClass;
  tabParty.className = inactiveTabClass;

  if (page === 'achievements') {
    achView.classList.remove('hidden');
    tabAch.className = activeTabClass;
    renderAchievementsTable();
  } else if (page === 'party') {
    partyView.classList.remove('hidden');
    tabParty.className = activeTabClass;
    loadPartiesData();
  } else {
    libView.classList.remove('hidden');
    tabLib.className = activeTabClass;
  }
}

export function goHome() {
  switchPage('library');
  selectFilter('all');
}

Object.assign(window, {
  goHome,
  switchPage,
  switchAuthTab,
  handleAuthSubmit,
  handleLogout,
  openProfileModal,
  closeProfileModal,
  toggleProfileEdit,
  handleSaveProfile,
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
  renderGames,
  renderAchievementsTable,
  handleImgError,
  selectParty,
  handleCreateParty,
  handleSearchPlayers,
  addPlayerToParty,
  openPublicProfileModal,
  closePublicProfileModal,
  handleCreateSharedList,
  selectSharedList,
  handleAddGameToSharedList,
  updateSharedGameField,
  removeSharedGame
});

initAuthListeners();
