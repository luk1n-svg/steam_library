import { supabaseClient, state, escapeHtml, showToast } from './state.js';
import { getActiveSession } from './auth.js';

function sanitizeImageUrl(url, fallbackUrl) {
  const trimmed = (url || '').trim();
  if (!trimmed) return fallbackUrl;
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./')
  ) {
    return trimmed;
  }
  return fallbackUrl;
}

export async function ensureUserProfile(user) {
  const defaultName = user.user_metadata?.username || user.email.split('@')[0];
  const { data } = await supabaseClient
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  if (data) {
    state.userProfile = data;
  } else {
    const { data: created, error: insErr } = await supabaseClient
      .from('profiles')
      .upsert({ id: user.id, username: defaultName }, { onConflict: 'id' })
      .select()
      .single();

    if (insErr) {
      const fallbackUsername = `${defaultName}_${user.id.slice(0, 4)}`;
      const { data: createdFallback } = await supabaseClient
        .from('profiles')
        .upsert({ id: user.id, username: fallbackUsername }, { onConflict: 'id' })
        .select()
        .single();
      state.userProfile = createdFallback || { id: user.id, username: defaultName, avatar_url: '', banner_url: '', bio: '' };
    } else {
      state.userProfile = created;
    }
  }

  updateHeaderProfileUI();
}

export function updateHeaderProfileUI() {
  const name = state.userProfile?.username || state.currentUser?.user_metadata?.username || state.currentUser?.email?.split('@')[0] || 'Hráč';
  document.getElementById('user-display-name').textContent = name;
  const avatarEl = document.getElementById('header-avatar');
  const fallbackAvatar = `https://placehold.co/80x80/182032/38bdf8?text=${encodeURIComponent(name.slice(0, 2).toUpperCase())}`;
  avatarEl.src = sanitizeImageUrl(state.userProfile?.avatar_url, fallbackAvatar);
}

export function openProfileModal() {
  if (!state.currentUser) return;
  const name = state.userProfile?.username || state.currentUser.email.split('@')[0];
  const fallbackAvatar = `https://placehold.co/120x120/182032/38bdf8?text=${encodeURIComponent(name.slice(0, 2).toUpperCase())}`;
  const avatarUrl = sanitizeImageUrl(state.userProfile?.avatar_url, fallbackAvatar);
  const bannerUrl = sanitizeImageUrl(state.userProfile?.banner_url, '');
  const bio = state.userProfile?.bio || '';

  document.getElementById('profile-username-display').textContent = name;
  document.getElementById('profile-email-display').textContent = state.currentUser.email;
  document.getElementById('profile-avatar-img').src = avatarUrl;

  const bannerImg = document.getElementById('profile-banner-img');
  if (bannerUrl) {
    bannerImg.src = bannerUrl;
    bannerImg.classList.remove('hidden');
  } else {
    bannerImg.removeAttribute('src');
    bannerImg.classList.add('hidden');
  }

  document.getElementById('profile-bio-display').textContent = bio || 'Zatím žádné bio. Klikni na „Upravit profil“ a napiš něco o sobě!';

  document.getElementById('edit-profile-username').value = name;
  document.getElementById('edit-profile-avatar').value = state.userProfile?.avatar_url || '';
  document.getElementById('edit-profile-banner').value = state.userProfile?.banner_url || '';
  document.getElementById('edit-profile-bio').value = bio;
  document.getElementById('profile-edit-form').classList.add('hidden');

  const totalGames = state.userGames.length;
  const totalPlatinums = state.userGames.filter(g => g.is_platinum).length;
  const totalHours = state.userGames.reduce((sum, g) => sum + Number(g.playtime_hours || 0), 0);

  const startedWithAch = state.userGames.filter(g => Number(g.achievements_total) > 0 && Number(g.achievements_unlocked) > 0);
  const avgCompletion = startedWithAch.length > 0
    ? Math.round(startedWithAch.reduce((sum, g) => sum + (Number(g.achievements_unlocked) / Number(g.achievements_total)) * 100, 0) / startedWithAch.length)
    : 0;

  document.getElementById('prof-stat-games').textContent = totalGames;
  document.getElementById('prof-stat-platinums').textContent = totalPlatinums;
  document.getElementById('prof-stat-agcr').textContent = `${avgCompletion} %`;
  document.getElementById('prof-stat-hours').textContent = `${totalHours.toFixed(1)} h`;

  const topGames = [...state.userGames]
    .filter(g => g.rating || (g.note && g.note.trim() !== ''))
    .sort((a, b) => (Number(b.rating || 0) - Number(a.rating || 0)) || (Number(b.playtime_hours) - Number(a.playtime_hours)))
    .slice(0, 6);

  const topContainer = document.getElementById('profile-top-games');
  if (topGames.length === 0) {
    topContainer.innerHTML = '<p class="text-xs text-slate-500 italic">Zatím jsi žádnou hru neohodnotil ani nepřidal poznámku. Klikni u libovolné hry na „★ Poznámka“.</p>';
  } else {
    topContainer.innerHTML = topGames.map(g => `
      <div class="flex items-start justify-between gap-3 p-2.5 rounded-xl bg-steam-bg border border-steam-border">
        <div class="min-w-0">
          <div class="text-xs font-bold text-white truncate">${escapeHtml(g.name)}</div>
          ${g.note ? `<p class="text-[11px] text-slate-400 mt-0.5 line-clamp-2">${escapeHtml(g.note)}</p>` : ''}
        </div>
        ${g.rating ? `<span class="shrink-0 px-2 py-0.5 rounded-md bg-amber-400/15 border border-amber-400/30 text-amber-300 text-xs font-bold">★ ${g.rating}/10</span>` : ''}
      </div>
    `).join('');
  }

  document.getElementById('profile-modal').classList.remove('hidden');
}

export function closeProfileModal() {
  document.getElementById('profile-modal').classList.add('hidden');
}

export function toggleProfileEdit() {
  document.getElementById('profile-edit-form').classList.toggle('hidden');
}

export async function handleSaveProfile(e) {
  e.preventDefault();
  const session = await getActiveSession();
  if (!session?.user) {
    showToast('Přihlášení vypršelo. Přihlas se prosím znovu.', 'error');
    return;
  }

  const username = document.getElementById('edit-profile-username').value.trim();
  const avatar_url = document.getElementById('edit-profile-avatar').value.trim();
  const banner_url = document.getElementById('edit-profile-banner').value.trim();
  const bio = document.getElementById('edit-profile-bio').value.trim();

  const { data, error } = await supabaseClient
    .from('profiles')
    .upsert({
      id: session.user.id,
      username,
      avatar_url,
      banner_url,
      bio,
      updated_at: new Date().toISOString()
    }, { onConflict: 'id' })
    .select()
    .single();

  if (error) {
    showToast('Chyba při ukládání profilu (přezdívka už může být obsazená): ' + error.message, 'error');
    return;
  }

  state.userProfile = data;
  updateHeaderProfileUI();
  openProfileModal();
  showToast('Profil byl úspěšně aktualizován!', 'success');
}
