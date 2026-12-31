import { initAuthListeners, switchAuthTab, handleAuthSubmit, handleLogout } from './auth.js';
import { openProfileModal, closeProfileModal, toggleProfileEdit, handleSaveProfile } from './profile.js';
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
  renderGames,
  handleRefreshAllEstimates,
  handleRefreshWishlistEstimates,
  cancelBulkEstimateRefresh,
  setPlatinumFilterMode,
  setProgressFilterMode,
  setEstimateFilterMode,
  setMissingPreset,
  resetLibraryFilters
} from './library.js';
import { renderAchievementsTable, toggleAchievementSort } from './achievements.js';
import {
  loadPartiesAndWorkspace,
  handleCreateParty,
  selectParty,
  handleSearchPlayers,
  handleInvitePlayer,
  handleCreateSharedList,
  selectSharedList,
  handleAddGameToSharedList,
  handleUpdateSharedItem,
  handleDeleteSharedItem,
  addPlayerToParty,
  updateSharedGameField,
  removeSharedGame,
  refreshAllMembersInSharedList,
  syncFriendLibrary,
  openPublicProfileModal,
  closePublicProfileModal,
  setPartyGameFilter,
  setPartyGameSort
} from './party.js';
import {
  renderReplayView,
  setReplayYear,
  focusReplayGame,
  clearReplayFocusedGame,
  syncReplayAchievementDates
} from './replay.js';
import {
  openGameDetailModal,
  closeGameDetailModal,
  refreshGameAchievements,
  filterDetailAchievements,
  handleSaveDetailCustomHours,
  recalculateGameEstimate
} from './gameDetail.js';
import { handleImgError } from './state.js';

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
    loadPartiesAndWorkspace();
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

async function safeHandleSteamImport(event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();

  if (window.location.search === '?') {
    window.history.replaceState({}, '', window.location.pathname);
  }

  const desktopInput = document.getElementById('steam-url-input');
  const mobileInput = document.getElementById('steam-url-input-mobile');
  const activeInput = document.activeElement === mobileInput ? mobileInput : desktopInput;
  const rawValue = (activeInput?.value || desktopInput?.value || mobileInput?.value || '').trim();

  if (desktopInput && !desktopInput.value && rawValue) desktopInput.value = rawValue;
  if (mobileInput && !mobileInput.value && rawValue) mobileInput.value = rawValue;

  return await handleSteamImport(event);
}

window.switchAuthTab = switchAuthTab;
window.handleAuthSubmit = handleAuthSubmit;
window.handleLogout = handleLogout;
window.openProfileModal = openProfileModal;
window.closeProfileModal = closeProfileModal;
window.toggleProfileEdit = toggleProfileEdit;
window.handleSaveProfile = handleSaveProfile;
window.openPublicProfileModal = openPublicProfileModal;
window.closePublicProfileModal = closePublicProfileModal;

window.handleSteamImport = safeHandleSteamImport;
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
window.handleRefreshAllEstimates = handleRefreshAllEstimates;
window.handleRefreshWishlistEstimates = handleRefreshWishlistEstimates;
window.cancelBulkEstimateRefresh = cancelBulkEstimateRefresh;
window.setPlatinumFilterMode = setPlatinumFilterMode;
window.setProgressFilterMode = setProgressFilterMode;
window.setEstimateFilterMode = setEstimateFilterMode;
window.setMissingPreset = setMissingPreset;
window.resetLibraryFilters = resetLibraryFilters;
window.renderAchievementsTable = renderAchievementsTable;
window.toggleAchievementSort = toggleAchievementSort;
window.switchPage = switchPage;
window.goHome = goHome;

window.renderReplayView = renderReplayView;
window.setReplayYear = setReplayYear;
window.focusReplayGame = focusReplayGame;
window.clearReplayFocusedGame = clearReplayFocusedGame;
window.syncReplayAchievementDates = syncReplayAchievementDates;

window.handleCreateParty = handleCreateParty;
window.selectParty = selectParty;
window.handleSearchPlayers = handleSearchPlayers;
window.handleInvitePlayer = handleInvitePlayer;
window.handleCreateSharedList = handleCreateSharedList;
window.selectSharedList = selectSharedList;
window.handleAddGameToSharedList = handleAddGameToSharedList;
window.handleUpdateSharedItem = handleUpdateSharedItem;
window.handleDeleteSharedItem = handleDeleteSharedItem;
window.addPlayerToParty = addPlayerToParty;
window.updateSharedGameField = updateSharedGameField;
window.removeSharedGame = removeSharedGame;
window.setPartyGameFilter = setPartyGameFilter;
window.setPartyGameSort = setPartyGameSort;

window.openGameDetailModal = openGameDetailModal;
window.closeGameDetailModal = closeGameDetailModal;
window.refreshGameAchievements = refreshGameAchievements;
window.filterDetailAchievements = filterDetailAchievements;
window.handleSaveDetailCustomHours = handleSaveDetailCustomHours;
window.recalculateGameEstimate = recalculateGameEstimate;
window.handleImgError = handleImgError;
window.refreshAllMembersInSharedList = refreshAllMembersInSharedList;
window.syncFriendLibrary = syncFriendLibrary;

window.addEventListener('DOMContentLoaded', async () => {
  if (window.location.search === '?') {
    window.history.replaceState({}, '', window.location.pathname);
  }

  for (const formId of ['steam-import-form', 'steam-import-form-mobile']) {
    const form = document.getElementById(formId);
    if (form && !form.dataset.boundImport) {
      form.dataset.boundImport = '1';
      form.addEventListener('submit', safeHandleSteamImport);
    }
  }

  initAuthListeners();

  const modalCloseHandlers = [
    ['game-detail-modal', closeGameDetailModal],
    ['public-profile-modal', closePublicProfileModal],
    ['profile-modal', closeProfileModal],
    ['note-modal', closeNoteModal],
    ['new-list-modal', closeNewListModal],
    ['assign-modal', closeAssignModal]
  ];

  for (const [modalId, closeFn] of modalCloseHandlers) {
    if (modalId === 'game-detail-modal') continue;
    const modalEl = document.getElementById(modalId);
    modalEl?.addEventListener('click', (e) => {
      if (e.target === modalEl) closeFn();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const [modalId, closeFn] of modalCloseHandlers) {
      const modalEl = document.getElementById(modalId);
      if (modalEl && !modalEl.classList.contains('hidden')) {
        closeFn();
        break;
      }
    }
  });
});
