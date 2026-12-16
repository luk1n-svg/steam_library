import { handleImgError } from './state.js';
import { switchAuthTab, handleAuthSubmit, handleLogout, initAuthListeners } from './auth.js';
import { openProfileModal, closeProfileModal, toggleProfileEdit, handleSaveProfile } from './profile.js';
import { renderAchievementsTable } from './achievements.js';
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
  const tabLib = document.getElementById('page-tab-library');
  const tabAch = document.getElementById('page-tab-achievements');

  const activeTabClass = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-steam-card text-white shadow transition cursor-pointer flex items-center gap-1.5';
  const inactiveTabClass = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer flex items-center gap-1.5';

  if (page === 'achievements') {
    libView.classList.add('hidden');
    achView.classList.remove('hidden');
    tabAch.className = activeTabClass;
    tabLib.className = inactiveTabClass;
    renderAchievementsTable();
  } else {
    achView.classList.add('hidden');
    libView.classList.remove('hidden');
    tabLib.className = activeTabClass;
    tabAch.className = inactiveTabClass;
  }
}

export function goHome() {
  switchPage('library');
  selectFilter('all');
}

// Zpřístupnění funkcí pro onclick / onsubmit atributy v HTML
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
  handleImgError
});

initAuthListeners();
