// ============================================================
// EditMash 2 — v7 Completa
// Limite de Assets Configurável (5 a 200 + ao vivo no 1/20!)
// Bloqueio/Liberação de Entrada • Até 50V/49A Tracks
// Botão/Modal de Jogadores • Deduplicação MQTT+PeerJS
// Botão Flutuante Media Bin Mobile • Foto de Perfil • Chat Toggle
// Chroma Key • GIFs • Texto • Mais Tempos • Salas Públicas
// ============================================================

const $ = (id) => document.getElementById(id);

const userProfile = JSON.parse(localStorage.getItem('editmash2_profile') || 'null') || {
  id: 'u_' + Math.random().toString(36).slice(2, 8),
  name: 'Editor_' + Math.floor(100 + Math.random() * 899),
  color: ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#db2777'][Math.floor(Math.random() * 6)],
  avatarUrl: ''
};

let pendingProfileAvatar = userProfile.avatarUrl || '';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function avatarInnerHtml(p) {
  if (p.avatarUrl) return `<img src="${p.avatarUrl}" alt="${escapeHtml(p.name)}" />`;
  return escapeHtml((p.name || 'E')[0].toUpperCase());
}

function saveProfile() {
  localStorage.setItem('editmash2_profile', JSON.stringify(userProfile));
  $('uiUserName').textContent = userProfile.name;
  $('uiUserAvatar').style.background = userProfile.color;
  $('uiUserAvatar').innerHTML = avatarInnerHtml(userProfile);
}
saveProfile();

async function processAvatarFile(file) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = 128; c.height = 128;
      const ctx = c.getContext('2d');
      const minSide = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - minSide) / 2, (img.height - minSide) / 2, minSide, minSide, 0, 0, 128, 128);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => resolve('');
    img.src = url;
  });
}

const PRESET_LOBBIES = [
  { name: 'Quick Chaos', timeline: 15, duration: 2, tracks: 4, maxVol: 150, maxAssets: 20, isPublic: true, unlimitedAssets: false, noTimer: false, allowMidJoin: true },
  { name: 'Precision Cut', timeline: 30, duration: 5, tracks: 3, maxVol: 100, maxAssets: 25, isPublic: true, unlimitedAssets: false, noTimer: false, allowMidJoin: false },
  { name: 'Layer Madness', timeline: 60, duration: 5, tracks: 12, maxVol: 150, maxAssets: 50, isPublic: true, unlimitedAssets: false, noTimer: true, allowMidJoin: true },
  { name: 'Pro Studio (Ilimitado)', timeline: 120, duration: 15, tracks: 15, maxVol: 150, maxAssets: 200, isPublic: true, unlimitedAssets: true, noTimer: true, allowMidJoin: true }
];

let state = {
  view: 'home',
  isHost: false,
  lobbyCode: '',
  lobbyConfig: { name: 'Quick Chaos', timeline: 30, duration: 3, tracks: 4, maxVol: 100, maxAssets: 20, isPublic: true, unlimitedAssets: false, noTimer: false, allowMidJoin: true },
  players: [],
  assets: [],
  clips: [],
  undoStack: [],
  selectedClipId: null,
  tool: 'select',
  snap: true,
  pxPerSec: 65,
  currentTime: 0,
  isPlaying: false,
  editsCount: 0,
  matchSecondsLeft: 180,
  chatVisible: true,
  binFilter: 'all',
  binSearch: '',
  library: []
};

const publicLobbiesMap = new Map();
const incomingChunks = new Map();
const seenMsgIds = new Set();
let clipboardClip = null;

let mqttClient = null;
let peer = null;
let hostConn = null;
let clientConns = [];
let bc = null;
let publicHeartbeatTimer = null;
let matchTimerInterval = null;
let rafId = null;
let lastRafTime = 0;

// Áudio + Compressor Anti-clipping
const mediaCache = new Map();
let audioCtx = null;
let masterGain = null;
let limiterNode = null;
let renderDest = null;

// Canvas offscreen reutilizável para Chroma Key
const chromaCanvas = document.createElement('canvas');
const chromaCtx = chromaCanvas.getContext('2d', { willReadFrequently: true });

function ensureAudioCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    limiterNode = audioCtx.createDynamicsCompressor();
    limiterNode.threshold.value = -6;
    limiterNode.knee.value = 12;
    limiterNode.ratio.value = 12;
    limiterNode.attack.value = 0.003;
    limiterNode.release.value = 0.15;

    renderDest = audioCtx.createMediaStreamDestination();
    masterGain.connect(limiterNode);
    limiterNode.connect(audioCtx.destination);
    limiterNode.connect(renderDest);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

window.addEventListener('pointerdown', () => {
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}, { passive: true });

function showToast(msg) {
  const t = $('mobileToast');
  if (!t) return;
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
}

function formatDurationBadge(sec) {
  const s = Math.max(0, Math.floor(sec));
  if (s >= 60) return `${Math.floor(s / 60)}m${s % 60 ? (s % 60) + 's' : ''}`;
  return `${s}s`;
}

// ---------- VISIBILIDADE DO CHAT (PC E MOBILE) ----------
function setChatVisible(visible) {
  state.chatVisible = visible;
  $('editorChatBox')?.classList.toggle('hidden', !visible);
  $('btnToggleChatAll')?.classList.toggle('active', visible);
  if (visible) {
    $('chatUnreadDot')?.classList.add('hidden');
    $('editorChatBox')?.classList.add('active-msg');
  }
}

$('btnToggleChatAll')?.addEventListener('click', () => setChatVisible(!state.chatVisible));
$('btnCloseChat')?.addEventListener('click', () => setChatVisible(false));

// ---------- BOTÃO FLUTUANTE MOBILE DO MEDIA BIN ----------
function syncMobileFabState() {
  const anyOpen =
    $('mediaBinPane')?.classList.contains('mobile-open') ||
    $('mediaDeckWrapper')?.classList.contains('mobile-open') ||
    $('inspectorPane')?.classList.contains('mobile-open');
  document.body.classList.toggle('mobile-drawer-open', !!anyOpen);
}

$('btnMobileBinFab')?.addEventListener('click', () => {
  if (state.lobbyConfig.unlimitedAssets) {
    $('mediaBinPane')?.classList.add('mobile-open');
    $('mediaDeckWrapper')?.classList.remove('mobile-open');
  } else {
    $('mediaDeckWrapper')?.classList.add('mobile-open');
    $('mediaBinPane')?.classList.remove('mobile-open');
  }
  $('inspectorPane')?.classList.remove('mobile-open');
  if (state.chatVisible && window.innerWidth <= 820) setChatVisible(false);
  syncMobileFabState();
});

// ---------- MODAL DE JOGADORES & CONTROLES AO VIVO DO HOST ----------
function renderPlayersModal() {
  $('modalPlayersTotal').textContent = state.players.length;
  $('modalLobbyCode').textContent = state.lobbyCode || '------';

  const canMidJoin = state.lobbyConfig.allowMidJoin !== false;
  const maxAssets = state.lobbyConfig.maxAssets || 20;

  $('hostMidJoinWrap').classList.toggle('hidden', !state.isHost);
  $('chkLiveAllowMidJoin').checked = canMidJoin;

  const showLiveAssets = state.isHost && !state.lobbyConfig.unlimitedAssets;
  $('hostMaxAssetsWrap')?.classList.toggle('hidden', !showLiveAssets);
  if ($('rngLiveMaxAssets')) $('rngLiveMaxAssets').value = maxAssets;
  if ($('lblLiveMaxAssets')) $('lblLiveMaxAssets').textContent = maxAssets;

  $('guestMidJoinStatus').classList.toggle('hidden', state.isHost);
  $('guestMidJoinStatus').textContent = canMidJoin
    ? `🔓 Entrada aberta • Limite: ${state.lobbyConfig.unlimitedAssets ? '∞' : maxAssets} assets`
    : `🔒 Sala trancada • Limite: ${state.lobbyConfig.unlimitedAssets ? '∞' : maxAssets} assets`;

  const list = $('modalPlayersList');
  list.innerHTML = state.players.map(p => {
    const clipCount = state.clips.filter(c => c.editedBy?.name === p.name).length;
    const isMe = p.id === userProfile.id;
    return `
      <div class="player-modal-row">
        <div class="player-modal-left">
          <span class="user-avatar" style="background:${p.color};width:34px;height:34px;font-size:13px;">${avatarInnerHtml(p)}</span>
          <div style="min-width:0;">
            <div class="player-modal-name">${escapeHtml(p.name)} ${p.isHost ? '👑' : ''} ${isMe ? '<span class="subtext">(Você)</span>' : ''}</div>
            <div class="player-modal-meta">${clipCount} clipe${clipCount === 1 ? '' : 's'} editado${clipCount === 1 ? '' : 's'}</div>
          </div>
        </div>
        <span class="player-color-dot" style="background:${p.color}" title="Cor na timeline"></span>
      </div>
    `;
  }).join('');
}

$('btnOpenPlayers')?.addEventListener('click', () => {
  renderPlayersModal();
  $('modalPlayers').classList.remove('hidden');
});

// Clicar no contador preto "1/20" abre o ajuste ao vivo pro Host
$('deckCounter')?.addEventListener('click', () => {
  if (state.isHost) {
    renderPlayersModal();
    $('modalPlayers').classList.remove('hidden');
  } else {
    showToast(`Limite da sala: ${state.lobbyConfig.maxAssets || 20} assets (só o host pode aumentar)`);
  }
});

$('btnCopyCodeInMatch')?.addEventListener('click', () => {
  navigator.clipboard?.writeText(state.lobbyCode);
  $('modalLobbyCode').textContent = 'COPIADO!';
  setTimeout(() => $('modalLobbyCode').textContent = state.lobbyCode, 1200);
});

$('chkLiveAllowMidJoin')?.addEventListener('change', (e) => {
  if (!state.isHost) return;
  state.lobbyConfig.allowMidJoin = e.target.checked;
  broadcastMsg({ type: 'CONFIG_UPDATE', allowMidJoin: state.lobbyConfig.allowMidJoin });
  publishPublicLobbyHeartbeat();
  renderPlayersModal();
  showToast(e.target.checked ? '🔓 Entradas durante a partida liberadas!' : '🔒 Sala trancada para novos jogadores!');
});

$('rngLiveMaxAssets')?.addEventListener('input', (e) => {
  if (!state.isHost) return;
  const val = Number(e.target.value);
  state.lobbyConfig.maxAssets = val;
  if ($('lblLiveMaxAssets')) $('lblLiveMaxAssets').textContent = val;
  renderAssetsUI();
});
$('rngLiveMaxAssets')?.addEventListener('change', (e) => {
  if (!state.isHost) return;
  const val = Number(e.target.value);
  state.lobbyConfig.maxAssets = val;
  broadcastMsg({ type: 'CONFIG_UPDATE', maxAssets: val });
  publishPublicLobbyHeartbeat();
  showToast(`Limite de assets alterado para ${val}!`);
});

// ---------- REDE PÚBLICA MQTT ----------
function initGlobalNetwork() {
  try {
    const globalBc = new BroadcastChannel('editmash2_public_global');
    globalBc.onmessage = (ev) => {
      if (ev.data?.type === 'PUB_HEARTBEAT') {
        publicLobbiesMap.set(ev.data.info.code, { ...ev.data.info, seenAt: Date.now() });
        renderPublicLobbies();
      } else if (ev.data?.type === 'PUB_REMOVE') {
        publicLobbiesMap.delete(ev.data.code);
        renderPublicLobbies();
      }
    };
    window._globalBc = globalBc;
  } catch {}

  if (!window.mqtt) {
    $('globalNetBadge').textContent = '🟠 Modo Local / PeerJS';
    return;
  }

  mqttClient = mqtt.connect('wss://broker.emqx.io:8084/mqtt', {
    clientId: 'em2_' + userProfile.id + '_' + Math.random().toString(36).slice(2, 5),
    clean: true,
    reconnectPeriod: 4000
  });

  mqttClient.on('connect', () => {
    $('globalNetBadge').textContent = '🟢 Rede Pública Online';
    $('netStatusDot').classList.add('online');
    mqttClient.subscribe('editmash2/public_lobbies/+');
    if (state.lobbyCode) mqttClient.subscribe(`editmash2/room/${state.lobbyCode}`);
  });

  mqttClient.on('offline', () => {
    $('globalNetBadge').textContent = '🟡 Reconectando...';
    $('netStatusDot').classList.remove('online');
  });

  mqttClient.on('message', (topic, payloadBuf) => {
    try {
      const text = new TextDecoder().decode(payloadBuf);
      if (topic.startsWith('editmash2/public_lobbies/')) {
        const code = topic.split('/').pop();
        if (!text) publicLobbiesMap.delete(code);
        else {
          const info = JSON.parse(text);
          if (info.code !== state.lobbyCode) publicLobbiesMap.set(info.code, { ...info, seenAt: Date.now() });
        }
        renderPublicLobbies();
      } else if (topic === `editmash2/room/${state.lobbyCode}`) {
        const packet = JSON.parse(text);
        if (packet.senderId !== userProfile.id) handleNetworkMessage(packet.msg);
      }
    } catch {}
  });

  setInterval(() => {
    const now = Date.now();
    let changed = false;
    publicLobbiesMap.forEach((v, k) => {
      if (now - v.seenAt > 15000) { publicLobbiesMap.delete(k); changed = true; }
    });
    if (changed) renderPublicLobbies();
  }, 6000);
}
initGlobalNetwork();

function renderPublicLobbies() {
  const grid = $('publicLobbiesGrid');
  if (!publicLobbiesMap.size) {
    grid.innerHTML = '<div class="empty-state">Nenhuma sala pública ativa no momento. Crie uma em "+ Create"!</div>';
    return;
  }
  grid.innerHTML = '';
  publicLobbiesMap.forEach((info) => {
    const isClosed = info.status === 'editor' && info.allowMidJoin === false;
    const badgeHtml = isClosed
      ? '<span class="lobby-closed-badge">🔒 Em partida</span>'
      : `<span class="lobby-live-badge">${info.status === 'editor' ? '🔥 Editando' : '🟢 Na Espera'}</span>`;

    const card = document.createElement('div');
    card.className = 'lobby-card live-public';
    card.innerHTML = `
      <div class="lobby-card-top">
        <div>
          <div class="lobby-title">${escapeHtml(info.name)}</div>
          <div class="subtext">Host: ${escapeHtml(info.hostName)}</div>
        </div>
        ${badgeHtml}
      </div>
      <div class="lobby-specs">
        <span>👥 ${info.playersCount}</span>
        <span>⏱ ${formatDurationBadge(info.timeline)}</span>
        <span>🎞 ${info.tracks}V</span>
        <span>${info.unlimitedAssets ? '♾ Ilimitado' : `🃏 ${info.maxAssets || 20} assets`}</span>
        <span>#${info.code}</span>
      </div>
      <button class="btn ${isClosed ? 'btn-outline' : 'btn-primary'} btn-sm" ${isClosed ? 'disabled' : ''}>
        ${isClosed ? 'Entrada fechada' : 'Entrar na Sala'}
      </button>
    `;
    if (!isClosed) {
      card.querySelector('button').addEventListener('click', () => joinExistingLobby(info.code));
    }
    grid.appendChild(card);
  });
}

// ---------- NAVEGAÇÃO ----------
function switchView(viewName) {
  state.view = viewName;
  ['home', 'library', 'waiting', 'editor', 'results'].forEach(v => $(`view-${v}`).classList.toggle('hidden', v !== viewName));
  $('mainNavLinks').classList.toggle('hidden', ['waiting', 'editor', 'results'].includes(viewName));
  $('matchHeaderInfo').classList.toggle('hidden', viewName !== 'editor');
  $('btnFinishRender').classList.toggle('hidden', !(viewName === 'editor' && state.isHost));
  $('btnLeaveMatch').classList.toggle('hidden', !['waiting', 'editor'].includes(viewName));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === viewName));
  if (viewName !== 'editor') {
    document.body.classList.remove('mobile-drawer-open');
    $('modalPlayers')?.classList.add('hidden');
  }
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.view === 'library') renderLibrary('recent');
    switchView(btn.dataset.view);
  });
});
$('btnHome').addEventListener('click', () => { if (state.view === 'home' || state.view === 'library') switchView('home'); });

// Gavetas Mobile
$('btnToggleInspMobile')?.addEventListener('click', () => {
  $('inspectorPane')?.classList.toggle('mobile-open');
  $('mediaBinPane')?.classList.remove('mobile-open');
  $('mediaDeckWrapper')?.classList.remove('mobile-open');
  syncMobileFabState();
});
$('btnCloseInspectorMobile')?.addEventListener('click', () => {
  $('inspectorPane')?.classList.remove('mobile-open');
  syncMobileFabState();
});
$('btnCloseBinMobile')?.addEventListener('click', () => {
  $('mediaBinPane')?.classList.remove('mobile-open');
  syncMobileFabState();
});

$('btnToggleAssetsMobile')?.addEventListener('click', () => {
  if (state.lobbyConfig.unlimitedAssets) {
    $('mediaBinPane')?.classList.toggle('mobile-open');
  } else {
    $('mediaDeckWrapper')?.classList.toggle('mobile-open');
  }
  $('inspectorPane')?.classList.remove('mobile-open');
  syncMobileFabState();
});

// Presets
function renderHomeLobbies() {
  const grid = $('lobbiesGrid');
  grid.innerHTML = '';
  PRESET_LOBBIES.forEach(p => {
    const card = document.createElement('div');
    card.className = `lobby-card ${p.unlimitedAssets ? 'pro-preset' : ''}`;
    card.innerHTML = `
      <div class="lobby-card-top">
        <div class="lobby-title">${p.name}</div>
        <span class="${p.unlimitedAssets ? 'lobby-pro-badge' : 'lobby-code'}">${p.unlimitedAssets ? '♾ ILIMITADO' : (p.isPublic ? 'PÚBLICA' : 'PRIVADA')}</span>
      </div>
      <div class="lobby-specs">
        <span>⏱ ${formatDurationBadge(p.timeline)}</span>
        <span>${p.noTimer ? '🕰 Livre' : `🕒 ${p.duration}m`}</span>
        <span>🎞 ${p.tracks}V/${Math.max(2, p.tracks - 1)}A</span>
        <span>${p.unlimitedAssets ? '♾ assets' : `🃏 ${p.maxAssets} assets`}</span>
      </div>
      <button class="btn ${p.unlimitedAssets ? 'btn-primary' : 'btn-outline'} btn-sm">Hospedar Sala</button>
    `;
    card.querySelector('button').addEventListener('click', () => hostNewLobby(p));
    grid.appendChild(card);
  });
}
renderHomeLobbies();

// Modais
document.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', () => $(btn.dataset.close)?.classList.add('hidden')));

// Modal Perfil com Foto
function renderProfileModalPreview() {
  $('profAvatarPreview').style.background = $('profColorInput').value;
  $('profAvatarPreview').innerHTML = pendingProfileAvatar
    ? `<img src="${pendingProfileAvatar}" />`
    : escapeHtml(($('profNameInput').value || 'E')[0].toUpperCase());
}

$('btnEditProfile').addEventListener('click', () => {
  pendingProfileAvatar = userProfile.avatarUrl || '';
  $('profNameInput').value = userProfile.name;
  $('profColorInput').value = userProfile.color;
  renderProfileModalPreview();
  $('modalProfile').classList.remove('hidden');
});

$('profPhotoInput')?.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  pendingProfileAvatar = await processAvatarFile(file);
  renderProfileModalPreview();
  e.target.value = '';
});
$('btnRemoveProfPhoto')?.addEventListener('click', () => { pendingProfileAvatar = ''; renderProfileModalPreview(); });
$('profColorInput').addEventListener('input', renderProfileModalPreview);
$('profNameInput').addEventListener('input', renderProfileModalPreview);

$('formProfile').addEventListener('submit', (e) => {
  e.preventDefault();
  userProfile.name = $('profNameInput').value.trim() || 'Editor';
  userProfile.color = $('profColorInput').value;
  userProfile.avatarUrl = pendingProfileAvatar;
  saveProfile();
  $('modalProfile').classList.add('hidden');
  const me = state.players.find(p => p.id === userProfile.id);
  if (me) {
    me.name = userProfile.name; me.color = userProfile.color; me.avatarUrl = userProfile.avatarUrl;
    renderWaitingPlayers();
    broadcastMsg({ type: 'PLAYER_UPDATE', player: { ...userProfile, isHost: state.isHost } });
  }
});

// Modal Criar Lobby
$('btnOpenCreate').addEventListener('click', () => $('modalCreate').classList.remove('hidden'));
$('btnOpenJoin').addEventListener('click', () => { $('joinErrorMsg').textContent = ''; $('modalJoin').classList.remove('hidden'); });

let selectedTimelineSec = 30;
document.querySelectorAll('#crtTimelineGroup .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#crtTimelineGroup .seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    selectedTimelineSec = Number(b.dataset.val);
  });
});
$('crtUnlimited')?.addEventListener('change', (e) => $('crtMaxAssetsField')?.classList.toggle('hidden', e.target.checked));
$('crtMaxAssets')?.addEventListener('input', (e) => $('lblCrtMaxAssets').textContent = e.target.value);
$('crtNoTimer')?.addEventListener('change', (e) => $('crtDurationField')?.classList.toggle('hidden', e.target.checked));
$('crtDuration').addEventListener('input', (e) => $('lblCrtDuration').textContent = `${e.target.value} min`);
$('crtTracks').addEventListener('input', (e) => $('lblCrtTracks').textContent = `${e.target.value}V / ${Math.max(2, e.target.value - 1)}A`);
$('crtVol').addEventListener('input', (e) => $('lblCrtVol').textContent = `${e.target.value}%`);

$('formCreateLobby').addEventListener('submit', (e) => {
  e.preventDefault();
  $('modalCreate').classList.add('hidden');
  hostNewLobby({
    name: $('crtName').value.trim() || 'EditMash 2 Room',
    timeline: selectedTimelineSec,
    duration: Number($('crtDuration').value),
    tracks: Number($('crtTracks').value),
    maxVol: Number($('crtVol').value),
    maxAssets: Number($('crtMaxAssets')?.value || 20),
    isPublic: $('crtPublic').checked,
    unlimitedAssets: !!$('crtUnlimited')?.checked,
    noTimer: !!$('crtNoTimer')?.checked,
    allowMidJoin: $('crtAllowMidJoin') ? !!$('crtAllowMidJoin').checked : true
  });
});

$('formJoinLobby').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('joinCodeInput').value.trim().toUpperCase();
  if (!code) return;
  $('modalJoin').classList.add('hidden');
  joinExistingLobby(code);
});

// ---------- REDE HÍBRIDA MULTIPLAYER (COM DEDUPLICAÇÃO) ----------
const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ]
};

function makeMsgId() {
  return userProfile.id + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function cleanupNetwork() {
  if (state.isHost && state.lobbyConfig.isPublic && state.lobbyCode) {
    if (mqttClient?.connected) mqttClient.publish(`editmash2/public_lobbies/${state.lobbyCode}`, '');
    window._globalBc?.postMessage({ type: 'PUB_REMOVE', code: state.lobbyCode });
  }
  clearInterval(publicHeartbeatTimer);
  if (mqttClient && state.lobbyCode) { try { mqttClient.unsubscribe(`editmash2/room/${state.lobbyCode}`); } catch {} }
  if (peer) { try { peer.destroy(); } catch {} peer = null; }
  if (bc) { try { bc.close(); } catch {} bc = null; }
  clientConns = []; hostConn = null;
  clearInterval(matchTimerInterval);
}

function resetMatchState(config, code, isHost) {
  state.isHost = isHost;
  state.lobbyCode = code;
  state.lobbyConfig = { allowMidJoin: true, maxAssets: 20, ...config };
  state.players = [{ ...userProfile, isHost }];
  state.assets = [];
  state.clips = [];
  state.undoStack = [];
  state.selectedClipId = null;
  state.currentTime = 0;
  state.isPlaying = false;
  state.editsCount = 0;
  state.matchSecondsLeft = config.duration * 60;
  state.binFilter = 'all';
  state.binSearch = '';
  seenMsgIds.clear();
  mediaCache.clear();
  $('waitChatMessages').innerHTML = '';
  $('editorChatLog').innerHTML = '';
}

function publishPublicLobbyHeartbeat() {
  if (!state.isHost || !state.lobbyConfig.isPublic || !state.lobbyCode) return;
  const info = {
    code: state.lobbyCode,
    name: state.lobbyConfig.name,
    hostName: userProfile.name,
    playersCount: state.players.length,
    timeline: state.lobbyConfig.timeline,
    tracks: state.lobbyConfig.tracks,
    maxAssets: state.lobbyConfig.maxAssets || 20,
    unlimitedAssets: !!state.lobbyConfig.unlimitedAssets,
    allowMidJoin: state.lobbyConfig.allowMidJoin !== false,
    status: state.view
  };
  if (mqttClient?.connected) mqttClient.publish(`editmash2/public_lobbies/${state.lobbyCode}`, JSON.stringify(info));
  window._globalBc?.postMessage({ type: 'PUB_HEARTBEAT', info });
}

function broadcastMsg(msg) {
  if (!msg._id) msg._id = makeMsgId();
  if (bc) bc.postMessage({ senderId: userProfile.id, msg });
  if (mqttClient?.connected && state.lobbyCode && msg.type !== 'ASSET_CHUNK') {
    mqttClient.publish(`editmash2/room/${state.lobbyCode}`, JSON.stringify({ senderId: userProfile.id, msg }));
  }
  if (state.isHost) clientConns.forEach(c => { if (c.open) c.send(msg); });
  else if (hostConn && hostConn.open) hostConn.send(msg);
}

function bytesToBase64(buffer) {
  const u8 = new Uint8Array(buffer);
  let bin = '';
  for (let j = 0; j < u8.length; j++) bin += String.fromCharCode(u8[j]);
  return btoa(bin);
}

async function broadcastAssetChunked(asset, targetConn = null) {
  const CHUNK_SIZE = 48 * 1024;
  const bytes = new Uint8Array(asset.arrayBuffer);
  const totalChunks = Math.ceil(bytes.length / CHUNK_SIZE);
  const meta = { _id: makeMsgId(), type: 'ASSET_META', id: asset.id, name: asset.name, assetType: asset.type, mime: asset.mime, duration: asset.duration, totalChunks };

  const sendPacket = (pkt) => {
    if (targetConn) { if (targetConn.open) targetConn.send(pkt); }
    else {
      if (bc) bc.postMessage({ senderId: userProfile.id, msg: pkt });
      if (state.isHost) clientConns.forEach(c => { if (c.open) c.send(pkt); });
      else if (hostConn && hostConn.open) hostConn.send(pkt);
      if (!targetConn && bytes.length <= 1.5 * 1024 * 1024 && mqttClient?.connected) {
        if (pkt.buffer) {
          mqttClient.publish(`editmash2/room/${state.lobbyCode}`, JSON.stringify({ senderId: userProfile.id, msg: { ...pkt, buffer: undefined, b64: bytesToBase64(pkt.buffer) } }));
        } else {
          mqttClient.publish(`editmash2/room/${state.lobbyCode}`, JSON.stringify({ senderId: userProfile.id, msg: pkt }));
        }
      }
    }
  };

  sendPacket(meta);
  for (let i = 0; i < totalChunks; i++) {
    const slice = bytes.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    sendPacket({ type: 'ASSET_CHUNK', id: asset.id, index: i, buffer: slice.buffer });
    await new Promise(r => setTimeout(r, 10));
  }
}

function hostNewLobby(config) {
  cleanupNetwork();
  const code = Math.random().toString(36).substring(2, 8).toUpperCase();
  resetMatchState(config, code, true);

  bc = new BroadcastChannel('editmash2_' + code);
  bc.onmessage = (ev) => { if (ev.data.senderId !== userProfile.id) handleNetworkMessage(ev.data.msg); };
  if (mqttClient?.connected) mqttClient.subscribe(`editmash2/room/${code}`);

  if (window.Peer) {
    peer = new Peer('editmash2-v1-' + code, { config: ICE_CONFIG });
    peer.on('connection', (conn) => {
      clientConns.push(conn);
      conn.on('data', (data) => {
        handleNetworkMessage(data);
        clientConns.forEach(other => { if (other.open && other.peer !== conn.peer) other.send(data); });
      });
      conn.on('open', async () => {
        if (state.view === 'editor' && state.lobbyConfig.allowMidJoin === false) return;
        conn.send({ _id: makeMsgId(), type: 'SYNC_FULL', config: state.lobbyConfig, players: state.players, clips: state.clips, view: state.view });
        for (const a of state.assets) await broadcastAssetChunked(a, conn);
      });
    });
  }

  publishPublicLobbyHeartbeat();
  publicHeartbeatTimer = setInterval(publishPublicLobbyHeartbeat, 4500);
  openWaitingRoom();
}

function joinExistingLobby(code) {
  cleanupNetwork();
  resetMatchState({ name: 'Conectando...', timeline: 30, duration: 3, tracks: 4, maxVol: 100, maxAssets: 20, isPublic: true, unlimitedAssets: false, noTimer: false, allowMidJoin: true }, code, false);

  bc = new BroadcastChannel('editmash2_' + code);
  bc.onmessage = (ev) => { if (ev.data.senderId !== userProfile.id) handleNetworkMessage(ev.data.msg); };

  if (mqttClient?.connected) {
    mqttClient.subscribe(`editmash2/room/${code}`, () => {
      broadcastMsg({ type: 'PLAYER_JOIN', player: { ...userProfile, isHost: false } });
      broadcastMsg({ type: 'REQ_SYNC', requesterId: userProfile.id });
    });
    setTimeout(() => {
      if (state.lobbyCode === code && state.lobbyConfig.name === 'Conectando...') {
        broadcastMsg({ type: 'REQ_SYNC', requesterId: userProfile.id });
      }
    }, 1000);
  } else {
    bc.postMessage({ senderId: userProfile.id, msg: { _id: makeMsgId(), type: 'PLAYER_JOIN', player: { ...userProfile, isHost: false } } });
    bc.postMessage({ senderId: userProfile.id, msg: { _id: makeMsgId(), type: 'REQ_SYNC', requesterId: userProfile.id } });
  }

  if (window.Peer) {
    peer = new Peer({ config: ICE_CONFIG });
    peer.on('open', () => {
      hostConn = peer.connect('editmash2-v1-' + code, { reliable: true });
      hostConn.on('open', () => hostConn.send({ _id: makeMsgId(), type: 'PLAYER_JOIN', player: { ...userProfile, isHost: false } }));
      hostConn.on('data', (data) => handleNetworkMessage(data));
    });
  }

  openWaitingRoom();
}

async function handleNetworkMessage(msg) {
  if (!msg || !msg.type) return;

  if (msg._id) {
    if (seenMsgIds.has(msg._id)) return;
    seenMsgIds.add(msg._id);
    if (seenMsgIds.size > 400) {
      seenMsgIds.delete(seenMsgIds.values().next().value);
    }
  }

  switch (msg.type) {
    case 'REQ_SYNC':
      if (state.isHost) {
        const known = state.players.some(p => p.id === msg.requesterId);
        if (!known && state.view === 'editor' && state.lobbyConfig.allowMidJoin === false) {
          broadcastMsg({
            type: 'JOIN_REJECTED',
            targetId: msg.requesterId,
            reason: 'A partida já começou e o host desativou entradas durante a partida.'
          });
          return;
        }
        broadcastMsg({ type: 'SYNC_FULL', config: state.lobbyConfig, players: state.players, clips: state.clips, view: state.view });
      }
      break;

    case 'JOIN_REJECTED':
      if (msg.targetId === userProfile.id) {
        alert(msg.reason || 'Não foi possível entrar nesta sala.');
        cleanupNetwork();
        switchView('home');
      }
      break;

    case 'CONFIG_UPDATE':
      if (typeof msg.allowMidJoin === 'boolean') state.lobbyConfig.allowMidJoin = msg.allowMidJoin;
      if (typeof msg.maxAssets === 'number') {
        state.lobbyConfig.maxAssets = msg.maxAssets;
        renderAssetsUI();
      }
      renderWaitingRoomDetails();
      if (!$('modalPlayers').classList.contains('hidden')) renderPlayersModal();
      break;

    case 'PLAYER_JOIN': {
      const alreadyIn = state.players.some(p => p.id === msg.player.id);
      if (state.isHost && !alreadyIn && state.view === 'editor' && state.lobbyConfig.allowMidJoin === false) {
        broadcastMsg({
          type: 'JOIN_REJECTED',
          targetId: msg.player.id,
          reason: 'A partida já começou e o host desativou entradas durante a partida.'
        });
        return;
      }
      const idx = state.players.findIndex(p => p.id === msg.player.id);
      if (idx === -1) state.players.push(msg.player);
      else state.players[idx] = msg.player;
      renderWaitingPlayers();
      if (state.isHost) {
        broadcastMsg({ type: 'PLAYERS_LIST', players: state.players });
        publishPublicLobbyHeartbeat();
      }
      break;
    }

    case 'PLAYER_UPDATE': {
      const idx = state.players.findIndex(p => p.id === msg.player.id);
      if (idx !== -1) state.players[idx] = msg.player;
      else state.players.push(msg.player);
      renderWaitingPlayers();
      break;
    }

    case 'PLAYERS_LIST':
      state.players = msg.players;
      renderWaitingPlayers();
      break;

    case 'SYNC_FULL':
      state.lobbyConfig = { allowMidJoin: true, maxAssets: 20, ...msg.config };
      state.players = msg.players;
      if (!state.players.some(p => p.id === userProfile.id)) state.players.push({ ...userProfile, isHost: false });
      msg.clips?.forEach(inc => {
        const i = state.clips.findIndex(c => c.id === inc.id);
        if (i === -1) state.clips.push(inc);
        else if (inc.updatedAt > state.clips[i].updatedAt) state.clips[i] = inc;
      });
      renderWaitingRoomDetails();
      if (msg.view === 'editor' && state.view !== 'editor') enterEditorView();
      else if (state.view === 'editor') { renderAssetsUI(); renderTimelineClips(); }
      break;

    case 'START_MATCH':
      if (state.view !== 'editor') enterEditorView();
      break;

    case 'CHAT':
      appendChatMessage(msg.sender, msg.color, msg.text);
      if (state.view === 'editor' && !state.chatVisible) $('chatUnreadDot')?.classList.remove('hidden');
      break;

    case 'ASSET_META':
      if (!state.assets.some(a => a.id === msg.id)) incomingChunks.set(msg.id, { meta: msg, parts: new Array(msg.totalChunks), received: 0 });
      break;

    case 'ASSET_CHUNK': {
      const entry = incomingChunks.get(msg.id);
      if (!entry || entry.parts[msg.index]) return;
      let chunkBytes;
      if (msg.b64) {
        const bin = atob(msg.b64);
        chunkBytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) chunkBytes[i] = bin.charCodeAt(i);
      } else chunkBytes = new Uint8Array(msg.buffer);
      entry.parts[msg.index] = chunkBytes;
      entry.received++;
      showToast(`Recebendo ${entry.meta.name.slice(0, 14)}... ${Math.round((entry.received / entry.meta.totalChunks) * 100)}%`);

      if (entry.received === entry.meta.totalChunks) {
        incomingChunks.delete(msg.id);
        const blob = new Blob(entry.parts, { type: entry.meta.mime });
        const buffer = await blob.arrayBuffer();
        const url = URL.createObjectURL(blob);
        const asset = { id: entry.meta.id, name: entry.meta.name, type: entry.meta.assetType, mime: entry.meta.mime, url, duration: entry.meta.duration, arrayBuffer: buffer };
        if (asset.type === 'gif') await prepareGifAsset(asset);
        state.assets.push(asset);
        renderAssetsUI();
        renderTimelineClips();
      }
      break;
    }

    case 'CLIP_UPSERT': {
      const incoming = msg.clip;
      const idx = state.clips.findIndex(c => c.id === incoming.id);
      if (idx === -1) state.clips.push(incoming);
      else if (incoming.updatedAt >= state.clips[idx].updatedAt) state.clips[idx] = incoming;
      state.editsCount++;
      renderTimelineClips();
      if (state.selectedClipId === incoming.id) syncInspectorFromClip();
      if (!$('modalPlayers').classList.contains('hidden')) renderPlayersModal();
      renderPreviewFrame();
      break;
    }

    case 'CLIP_DELETE':
      state.clips = state.clips.filter(c => c.id !== msg.clipId);
      if (state.selectedClipId === msg.clipId) { state.selectedClipId = null; syncInspectorFromClip(); }
      renderTimelineClips();
      renderPreviewFrame();
      break;

    case 'FINISH_RENDER':
      if (!state.isHost) startBrowserRender('720_30', true);
      break;
  }
}

// ---------- SALA DE ESPERA ----------
function openWaitingRoom() { switchView('waiting'); renderWaitingRoomDetails(); }

function renderWaitingRoomDetails() {
  $('waitLobbyName').textContent = state.lobbyConfig.name;
  $('waitVisibilityLabel').textContent = state.lobbyConfig.isPublic ? '🌐 Sala Pública — Visível para todos' : '🔒 Sala Privada — Apenas por código';
  $('waitLobbyCode').textContent = state.lobbyCode;
  $('waitModifiers').innerHTML = `
    <span class="mod-chip">⏱ Timeline: ${formatDurationBadge(state.lobbyConfig.timeline)}</span>
    <span class="mod-chip">${state.lobbyConfig.noTimer ? '🕰 Sem Timer' : `🕒 Partida: ${state.lobbyConfig.duration}m`}</span>
    <span class="mod-chip">🎞 ${state.lobbyConfig.tracks}V / ${Math.max(2, state.lobbyConfig.tracks - 1)}A</span>
    <span class="mod-chip">${state.lobbyConfig.allowMidJoin !== false ? '🚪 Entrada livre na partida' : '🔒 Tranca ao iniciar'}</span>
    <span class="mod-chip">${state.lobbyConfig.unlimitedAssets ? '♾ Media Bin Ilimitado' : `🃏 Até ${state.lobbyConfig.maxAssets || 20} assets`}</span>
  `;
  $('btnStartMatch').classList.toggle('hidden', !state.isHost);
  $('waitHostNotice').classList.toggle('hidden', state.isHost);
  renderWaitingPlayers();
}

function renderWaitingPlayers() {
  $('waitPlayerCount').textContent = state.players.length;
  $('hdrPlayersCountNum').textContent = state.players.length;
  $('waitPlayersGrid').innerHTML = state.players.map(p => `
    <div class="player-tile">
      <span class="user-avatar" style="background:${p.color}">${avatarInnerHtml(p)}</span>
      <span>${escapeHtml(p.name)} ${p.isHost ? '👑' : ''}</span>
    </div>
  `).join('');
  if (!$('modalPlayers').classList.contains('hidden')) renderPlayersModal();
}

$('btnCopyCode').addEventListener('click', () => {
  navigator.clipboard?.writeText(state.lobbyCode);
  $('waitLobbyCode').textContent = 'COPIADO!';
  setTimeout(() => $('waitLobbyCode').textContent = state.lobbyCode, 1200);
});
$('btnStartMatch').addEventListener('click', () => {
  broadcastMsg({ type: 'START_MATCH' });
  enterEditorView();
  publishPublicLobbyHeartbeat();
});
$('btnLeaveMatch').addEventListener('click', () => { cleanupNetwork(); state.isPlaying = false; switchView('home'); });

// ---------- CHAT ----------
function appendChatMessage(sender, color, text) {
  const html = `<div><strong style="color:${color}">${escapeHtml(sender)}:</strong> ${escapeHtml(text)}</div>`;
  $('waitChatMessages').insertAdjacentHTML('beforeend', html);
  $('waitChatMessages').scrollTop = $('waitChatMessages').scrollHeight;
  const log = $('editorChatLog');
  log.insertAdjacentHTML('beforeend', html);
  log.scrollTop = log.scrollHeight;
  $('editorChatBox').classList.add('active-msg');
  clearTimeout(window._chatFadeTimeout);
  window._chatFadeTimeout = setTimeout(() => $('editorChatBox').classList.remove('active-msg'), 3500);
}

$('waitChatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const txt = $('waitChatInput').value.trim();
  if (!txt) return;
  $('waitChatInput').value = '';
  appendChatMessage(userProfile.name, userProfile.color, txt);
  broadcastMsg({ type: 'CHAT', sender: userProfile.name, color: userProfile.color, text: txt });
});
$('editorChatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const txt = $('editorChatInput').value.trim();
  if (!txt) return;
  $('editorChatInput').value = '';
  appendChatMessage(userProfile.name, userProfile.color, txt);
  broadcastMsg({ type: 'CHAT', sender: userProfile.name, color: userProfile.color, text: txt });
});

// ---------- ENTRAR NO EDITOR ----------
function enterEditorView() {
  switchView('editor');
  $('hdrMatchName').textContent = state.lobbyConfig.name;
  $('hdrPlayersCountNum').textContent = state.players.length;

  const isUnlimited = !!state.lobbyConfig.unlimitedAssets;
  $('mediaBinPane')?.classList.toggle('hidden', !isUnlimited);
  $('mediaDeckWrapper')?.classList.toggle('hidden', isUnlimited);
  if ($('btnToggleAssetsMobile')) $('btnToggleAssetsMobile').textContent = isUnlimited ? '📁 Bin' : '🃏 Mídia';
  if ($('fabBinLabel')) $('fabBinLabel').textContent = isUnlimited ? '📁 Media Bin' : '🃏 Mídia';

  setChatVisible(window.innerWidth > 820);

  state.pxPerSec = state.lobbyConfig.timeline >= 120 ? 28 : 65;
  $('rngTimelineZoom').value = state.pxPerSec;

  buildTimelineStructure();
  renderAssetsUI();
  renderTimelineClips();
  startMatchTimer();
  renderPreviewFrame();
  syncMobileFabState();
}

function startMatchTimer() {
  clearInterval(matchTimerInterval);
  if (state.lobbyConfig.noTimer) {
    $('hdrMatchTimer').textContent = '∞ LIVRE';
    $('hdrMatchTimer').classList.add('free-mode');
    return;
  }
  $('hdrMatchTimer').classList.remove('free-mode');
  updateTimerDisplay();
  matchTimerInterval = setInterval(() => {
    state.matchSecondsLeft--;
    updateTimerDisplay();
    if (state.matchSecondsLeft <= 0) {
      clearInterval(matchTimerInterval);
      if (state.isHost) {
        broadcastMsg({ type: 'FINISH_RENDER' });
        startBrowserRender('720_30', true);
      }
    }
  }, 1000);
}

function updateTimerDisplay() {
  const m = Math.floor(Math.max(0, state.matchSecondsLeft) / 60);
  const s = Math.max(0, state.matchSecondsLeft) % 60;
  $('hdrMatchTimer').textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ---------- DECODIFICADOR DE GIFS ANIMADOS ----------
async function prepareGifAsset(asset) {
  try {
    if ('ImageDecoder' in window) {
      const decoder = new ImageDecoder({ data: asset.arrayBuffer, type: 'image/gif' });
      await decoder.tracks.ready;
      const count = decoder.tracks.selectedTrack.frameCount;
      const frames = []; let totalMs = 0;
      for (let i = 0; i < count; i++) {
        const res = await decoder.decode({ frameIndex: i });
        const c = document.createElement('canvas');
        c.width = res.image.displayWidth; c.height = res.image.displayHeight;
        c.getContext('2d').drawImage(res.image, 0, 0);
        const delayMs = Math.max(20, (res.image.duration || 100000) / 1000);
        res.image.close();
        frames.push({ canvas: c, startMs: totalMs, delayMs });
        totalMs += delayMs;
      }
      asset.gifFrames = frames; asset.gifTotalMs = Math.max(100, totalMs);
      return;
    }
    if (window.GifReader) {
      const reader = new GifReader(new Uint8Array(asset.arrayBuffer));
      const w = reader.width, h = reader.height;
      const persistent = new Uint8ClampedArray(w * h * 4);
      const frames = []; let totalMs = 0;
      for (let i = 0; i < reader.numFrames(); i++) {
        const info = reader.frameInfo(i);
        const prevSnap = info.disposal === 3 ? new Uint8ClampedArray(persistent) : null;
        reader.decodeAndBlitFrameRGBA(i, persistent);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(persistent), w, h), 0, 0);
        const delayMs = Math.max(20, (info.delay || 10) * 10);
        frames.push({ canvas: c, startMs: totalMs, delayMs });
        totalMs += delayMs;
        if (info.disposal === 2) {
          for (let py = info.y; py < info.y + info.height; py++) {
            for (let px = info.x; px < info.x + info.width; px++) {
              const idx = (py * w + px) * 4;
              persistent[idx] = persistent[idx + 1] = persistent[idx + 2] = persistent[idx + 3] = 0;
            }
          }
        } else if (info.disposal === 3 && prevSnap) persistent.set(prevSnap);
      }
      asset.gifFrames = frames; asset.gifTotalMs = Math.max(100, totalMs);
    }
  } catch (err) { console.warn('GIF fallback:', err); }
}

// ---------- UPLOAD ----------
async function handleFileInput(e) {
  const files = Array.from(e.target.files);
  const maxAssets = state.lobbyConfig.unlimitedAssets ? Infinity : (state.lobbyConfig.maxAssets || 20);
  for (const file of files) {
    if (state.assets.length >= maxAssets) {
      showToast(`Limite de ${maxAssets} assets atingido! ${state.isHost ? 'Clique no contador para aumentar.' : ''}`);
      break;
    }
    await addLocalMediaFile(file);
  }
  e.target.value = '';
}
$('fileUploadInput')?.addEventListener('change', handleFileInput);
$('binFileUploadInput')?.addEventListener('change', handleFileInput);

$('binSearchInput')?.addEventListener('input', (e) => { state.binSearch = e.target.value.toLowerCase(); renderMediaBin(); });
document.querySelectorAll('#binFilterPills .bin-pill').forEach(p => {
  p.addEventListener('click', () => {
    document.querySelectorAll('#binFilterPills .bin-pill').forEach(x => x.classList.remove('active'));
    p.classList.add('active');
    state.binFilter = p.dataset.filter;
    renderMediaBin();
  });
});

async function addLocalMediaFile(file) {
  const isGif = file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif');
  const assetType = isGif ? 'gif' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'image';
  const buffer = await file.arrayBuffer();
  const url = URL.createObjectURL(file);
  let duration = 5;

  if (assetType === 'video' || assetType === 'audio') {
    duration = await new Promise((resolve) => {
      const el = document.createElement(assetType);
      el.preload = 'metadata'; el.playsInline = true;
      el.onloadedmetadata = () => resolve(Math.min(el.duration || 5, state.lobbyConfig.timeline));
      el.onerror = () => resolve(5);
      el.src = url;
    });
  }

  const asset = {
    id: 'ast_' + Math.random().toString(36).slice(2, 9),
    name: file.name, type: assetType,
    mime: file.type || (isGif ? 'image/gif' : 'application/octet-stream'),
    url, duration, arrayBuffer: buffer
  };
  if (assetType === 'gif') await prepareGifAsset(asset);
  state.assets.push(asset);
  renderAssetsUI();
  showToast(`"${file.name.slice(0, 15)}" importado!`);

  if (buffer.byteLength < 12 * 1024 * 1024) broadcastAssetChunked(asset);
}

function renderAssetsUI() {
  if ($('fabBinCount')) $('fabBinCount').textContent = state.assets.length;
  if (state.lobbyConfig.unlimitedAssets) renderMediaBin();
  else renderMediaDeck();
}

function bindAssetDragAndTap(el, asset) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startX = e.clientX, startY = e.clientY;
    let ghost = null, moved = false;

    const onMove = (me) => {
      if (Math.hypot(me.clientX - startX, me.clientY - startY) > 10 && !moved) {
        moved = true;
        ghost = el.cloneNode(true);
        ghost.classList.add('drag-ghost');
        document.body.appendChild(ghost);
      }
      if (ghost) {
        ghost.style.left = (me.clientX - 44) + 'px';
        ghost.style.top = (me.clientY - 44) + 'px';
        document.querySelectorAll('.track-row').forEach(r => r.classList.remove('drag-over'));
        const overRow = document.elementsFromPoint(me.clientX, me.clientY).find(n => n.classList?.contains('track-row'));
        if (overRow) overRow.classList.add('drag-over');
      }
    };

    const onUp = (ue) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.querySelectorAll('.track-row').forEach(r => r.classList.remove('drag-over'));

      if (ghost) {
        const overRow = document.elementsFromPoint(ue.clientX, ue.clientY).find(n => n.classList?.contains('track-row'));
        ghost.remove();
        if (overRow) {
          const wantKind = asset.type === 'audio' ? 'audio' : 'video';
          if (overRow.dataset.kind === wantKind) {
            const rect = $('tracksContainer').getBoundingClientRect();
            const t = snapTime(Math.max(0, ue.clientX - rect.left) / state.pxPerSec);
            createClipFromAsset(asset, overRow.dataset.trackId, t);
            closeMobileAssets();
          }
        }
      } else if (!moved) {
        const targetTrack = asset.type === 'audio' ? 'A1' : 'V1';
        createClipFromAsset(asset, targetTrack, state.currentTime);
        showToast(`Inserido em ${targetTrack}`);
        closeMobileAssets();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
}

function closeMobileAssets() {
  if (window.innerWidth <= 820) {
    $('mediaDeckWrapper')?.classList.remove('mobile-open');
    $('mediaBinPane')?.classList.remove('mobile-open');
    syncMobileFabState();
  }
}

function renderMediaDeck() {
  const deck = $('mediaDeck');
  if (!deck) return;
  deck.innerHTML = '';
  const maxAssets = state.lobbyConfig.maxAssets || 20;
  $('deckCounter').textContent = `${state.assets.length}/${maxAssets}`;
  const total = state.assets.length;
  state.assets.forEach((asset, idx) => {
    const card = document.createElement('div');
    card.className = 'media-card';
    card.style.transform = `rotate(${(idx - (total - 1) / 2) * 3.5}deg)`;
    let thumbHtml = '🎵';
    if (asset.type === 'image' || asset.type === 'gif') thumbHtml = `<img src="${asset.url}" />`;
    else if (asset.type === 'video') thumbHtml = `<video src="${asset.url}#t=0.5" muted playsinline></video>`;
    card.innerHTML = `
      <div class="media-card-thumb">${thumbHtml}</div>
      <div class="media-card-name">${escapeHtml(asset.name)}</div>
      <span class="media-card-badge badge-${asset.type}">${asset.type}</span>
    `;
    bindAssetDragAndTap(card, asset);
    deck.appendChild(card);
  });
}

function renderMediaBin() {
  const grid = $('mediaBinGrid');
  if (!grid) return;
  $('binCountBadge').textContent = `${state.assets.length} / ∞`;
  const filtered = state.assets.filter(a => {
    if (state.binFilter !== 'all' && a.type !== state.binFilter) return false;
    if (state.binSearch && !a.name.toLowerCase().includes(state.binSearch)) return false;
    return true;
  });

  if (!filtered.length) {
    grid.innerHTML = `<div class="bin-empty">${state.assets.length ? 'Nenhum arquivo encontrado no filtro.' : 'Clique em "+ Importar" para adicionar quantos vídeos, GIFs, áudios e imagens quiser!'}</div>`;
    return;
  }

  grid.innerHTML = '';
  filtered.forEach(asset => {
    const tile = document.createElement('div');
    tile.className = 'bin-tile';
    let thumbHtml = '🎵';
    if (asset.type === 'image' || asset.type === 'gif') thumbHtml = `<img src="${asset.url}" />`;
    else if (asset.type === 'video') thumbHtml = `<video src="${asset.url}#t=0.5" muted playsinline></video>`;

    tile.innerHTML = `
      <div class="bin-tile-thumb">
        ${thumbHtml}
        <span class="bin-dur">${asset.type.toUpperCase()} • ${asset.duration.toFixed(1)}s</span>
      </div>
      <div class="bin-tile-name" title="${escapeHtml(asset.name)}">${escapeHtml(asset.name)}</div>
    `;
    bindAssetDragAndTap(tile, asset);
    grid.appendChild(tile);
  });
}

// ---------- PROPRIEDADES PADRÃO DO CLIPE ----------
function defaultProps() {
  return {
    zoomX: 1, zoomY: 1, linkZoom: true, posX: 0, posY: 0, rotation: 0,
    flipH: false, flipV: false, cropL: 0, cropR: 0, cropT: 0, cropB: 0,
    speed: 100, volume: 100, freeze: false,
    chromaEnabled: false, chromaColor: '#00ff00', chromaSimilarity: 35, chromaSmoothness: 12
  };
}

// ---------- TEXTO (T+) ----------
$('btnAddText').addEventListener('click', () => {
  pushUndo();
  const topVideoTrack = `V${Math.min(state.lobbyConfig.tracks, 2)}`;
  const clip = {
    id: 'txt_' + Math.random().toString(36).slice(2, 9),
    clipType: 'text', assetId: null, trackId: topVideoTrack,
    startTime: Math.min(state.lobbyConfig.timeline - 1, state.currentTime),
    duration: Math.min(4, state.lobbyConfig.timeline - state.currentTime),
    sourceOffset: 0, updatedAt: Date.now(),
    editedBy: { name: userProfile.name, color: userProfile.color },
    props: defaultProps(),
    textProps: { content: 'EDITMASH 2', font: 'Impact, sans-serif', size: 76, color: '#ffffff', strokeColor: '#000000', strokeWidth: 7, bgColor: '#000000', bgOpacity: 0 }
  };
  state.clips.push(clip);
  state.selectedClipId = clip.id;
  state.editsCount++;
  broadcastMsg({ type: 'CLIP_UPSERT', clip });
  renderTimelineClips();
  syncInspectorFromClip();
  renderPreviewFrame();
  if (window.innerWidth <= 820) {
    $('inspectorPane').classList.add('mobile-open');
    syncMobileFabState();
  }
});

// ---------- TIMELINE (ATÉ 50V / 49A) ----------
function getTrackIds() {
  const vCount = state.lobbyConfig.tracks;
  const aCount = Math.max(2, vCount - 1);
  const tracks = [];
  for (let i = vCount; i >= 1; i--) tracks.push({ id: `V${i}`, kind: 'video' });
  for (let i = 1; i <= aCount; i++) tracks.push({ id: `A${i}`, kind: 'audio' });
  return tracks;
}

function buildTimelineStructure() {
  const tracks = getTrackIds();
  const totalWidth = state.lobbyConfig.timeline * state.pxPerSec + 140;

  const hdr = $('trackHeaders');
  hdr.innerHTML = '<div class="ruler-corner"></div>';
  tracks.forEach(t => hdr.insertAdjacentHTML('beforeend', `<div class="track-header-item"><span class="dot ${t.kind}"></span>${t.id}</div>`));
  $('timelineScroll').onscroll = () => { hdr.scrollTop = $('timelineScroll').scrollTop; };

  const ruler = $('timelineRuler');
  ruler.style.width = totalWidth + 'px';
  ruler.innerHTML = '';
  const stepSec = state.pxPerSec < 26 ? 5 : state.pxPerSec < 40 ? 2 : 1;
  for (let s = 0; s <= state.lobbyConfig.timeline; s += stepSec) {
    const tick = document.createElement('div');
    tick.className = 'ruler-tick';
    tick.style.left = (s * state.pxPerSec) + 'px';
    const mm = Math.floor(s / 60), ss = s % 60;
    tick.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
    ruler.appendChild(tick);
  }

  const container = $('tracksContainer');
  container.style.width = totalWidth + 'px';
  container.innerHTML = '';
  tracks.forEach(t => {
    const row = document.createElement('div');
    row.className = 'track-row';
    row.dataset.trackId = t.id;
    row.dataset.kind = t.kind;
    container.appendChild(row);
  });
  updatePlayheadUI();
}

let isScrubbing = false;
$('timelineRuler').addEventListener('pointerdown', (e) => { e.preventDefault(); isScrubbing = true; scrubToEvent(e); });
window.addEventListener('pointermove', (e) => { if (isScrubbing) scrubToEvent(e); });
window.addEventListener('pointerup', () => { isScrubbing = false; });
window.addEventListener('pointercancel', () => { isScrubbing = false; });

function scrubToEvent(e) {
  const rect = $('timelineRuler').getBoundingClientRect();
  state.currentTime = Math.min(state.lobbyConfig.timeline, Math.max(0, e.clientX - rect.left) / state.pxPerSec);
  updatePlayheadUI();
  renderPreviewFrame();
}

function updatePlayheadUI() {
  $('playhead').style.left = (state.currentTime * state.pxPerSec) + 'px';
  const mins = Math.floor(state.currentTime / 60);
  const secs = Math.floor(state.currentTime % 60);
  const frames = Math.floor((state.currentTime % 1) * 30);
  $('uiTimecode').textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
}

$('rngTimelineZoom').addEventListener('input', (e) => {
  state.pxPerSec = Number(e.target.value);
  buildTimelineStructure();
  renderTimelineClips();
});

function pushUndo() {
  state.undoStack.push(JSON.stringify(state.clips));
  if (state.undoStack.length > 25) state.undoStack.shift();
}

function createClipFromAsset(asset, trackId, startTime) {
  pushUndo();
  const clip = {
    id: 'clp_' + Math.random().toString(36).slice(2, 9),
    clipType: 'media', assetId: asset.id, trackId,
    startTime: Math.max(0, Math.min(state.lobbyConfig.timeline - 0.5, startTime)),
    duration: Math.min(asset.duration, state.lobbyConfig.timeline - startTime),
    sourceOffset: 0, updatedAt: Date.now(),
    editedBy: { name: userProfile.name, color: userProfile.color },
    props: defaultProps()
  };
  state.clips.push(clip);
  state.selectedClipId = clip.id;
  state.editsCount++;
  broadcastMsg({ type: 'CLIP_UPSERT', clip });
  renderTimelineClips();
  syncInspectorFromClip();
  renderPreviewFrame();
}

function snapTime(t, ignoreClipId = null) {
  if (!state.snap) return Math.max(0, t);
  const threshold = 10 / state.pxPerSec;
  if (Math.abs(t - state.currentTime) < threshold) return state.currentTime;
  if (Math.abs(t) < threshold) return 0;
  for (const c of state.clips) {
    if (c.id === ignoreClipId) continue;
    if (Math.abs(t - c.startTime) < threshold) return c.startTime;
    if (Math.abs(t - (c.startTime + c.duration)) < threshold) return c.startTime + c.duration;
  }
  return Math.max(0, t);
}

function renderTimelineClips() {
  document.querySelectorAll('.timeline-clip').forEach(el => el.remove());

  state.clips.forEach(clip => {
    const row = document.querySelector(`.track-row[data-track-id="${clip.trackId}"]`);
    if (!row) return;
    const isText = clip.clipType === 'text';
    const asset = isText ? null : state.assets.find(a => a.id === clip.assetId);
    if (!isText && !asset) return;

    const el = document.createElement('div');
    const kindCls = isText ? 'text-clip' : asset.type === 'audio' ? 'audio-clip' : asset.type === 'gif' ? 'gif-clip' : 'video-clip';
    el.className = `timeline-clip ${kindCls}`;
    if (clip.id === state.selectedClipId) el.classList.add('selected');
    if (state.tool === 'blade') el.classList.add('blade-hover');

    el.style.left = (clip.startTime * state.pxPerSec) + 'px';
    el.style.width = Math.max(26, clip.duration * state.pxPerSec) + 'px';
    if (clip.editedBy && clip.editedBy.name !== userProfile.name) el.style.borderColor = clip.editedBy.color;

    const label = isText ? `T: ${clip.textProps.content}` : (clip.props.chromaEnabled ? `🟩 ${asset.name}` : asset.name);
    el.innerHTML = `
      <div class="clip-trim-handle left"></div>
      <span class="clip-label">${escapeHtml(label)}</span>
      ${clip.editedBy ? `<span class="clip-peer-badge" style="background:${clip.editedBy.color}">${escapeHtml(clip.editedBy.name.slice(0, 6))}</span>` : ''}
      <div class="clip-trim-handle right"></div>
    `;

    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault();
      if (state.tool === 'blade') {
        const rect = el.getBoundingClientRect();
        splitClipAt(clip, clip.startTime + (e.clientX - rect.left) / state.pxPerSec);
        return;
      }
      state.selectedClipId = clip.id;
      syncInspectorFromClip();
      document.querySelectorAll('.timeline-clip').forEach(n => n.classList.remove('selected'));
      el.classList.add('selected');

      const isTrimL = e.target.classList.contains('left');
      const isTrimR = e.target.classList.contains('right');
      const startX = e.clientX;
      const origStart = clip.startTime, origDur = clip.duration, origOffset = clip.sourceOffset;
      let lastNetSend = 0;
      pushUndo();

      const onMove = (me) => {
        const dt = (me.clientX - startX) / state.pxPerSec;
        if (isTrimL) {
          const clampedDt = Math.min(origDur - 0.2, Math.max(-origStart, dt));
          clip.startTime = origStart + clampedDt;
          clip.duration = origDur - clampedDt;
          clip.sourceOffset = Math.max(0, origOffset + clampedDt);
        } else if (isTrimR) {
          clip.duration = Math.max(0.2, origDur + dt);
        } else {
          clip.startTime = snapTime(origStart + dt, clip.id);
          const targetRow = document.elementsFromPoint(me.clientX, me.clientY).find(n => n.classList?.contains('track-row'));
          if (targetRow) {
            const wantKind = (!isText && asset.type === 'audio') ? 'audio' : 'video';
            if (targetRow.dataset.kind === wantKind && targetRow !== el.parentElement) {
              clip.trackId = targetRow.dataset.trackId;
              targetRow.appendChild(el);
            }
          }
        }
        clip.updatedAt = Date.now();
        clip.editedBy = { name: userProfile.name, color: userProfile.color };
        el.style.left = (clip.startTime * state.pxPerSec) + 'px';
        el.style.width = Math.max(26, clip.duration * state.pxPerSec) + 'px';
        renderPreviewFrame();
        if (Date.now() - lastNetSend > 50) { lastNetSend = Date.now(); broadcastMsg({ type: 'CLIP_UPSERT', clip }); }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        state.editsCount++;
        broadcastMsg({ type: 'CLIP_UPSERT', clip });
        renderTimelineClips();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    row.appendChild(el);
  });
}

function splitClipAt(clip, splitTime) {
  if (splitTime <= clip.startTime + 0.1 || splitTime >= clip.startTime + clip.duration - 0.1) return;
  pushUndo();
  const firstDur = splitTime - clip.startTime;
  const secondDur = clip.duration - firstDur;
  clip.duration = firstDur; clip.updatedAt = Date.now();
  clip.editedBy = { name: userProfile.name, color: userProfile.color };

  const rightClip = JSON.parse(JSON.stringify(clip));
  rightClip.id = (clip.clipType === 'text' ? 'txt_' : 'clp_') + Math.random().toString(36).slice(2, 9);
  rightClip.startTime = splitTime; rightClip.duration = secondDur;
  rightClip.sourceOffset = clip.sourceOffset + firstDur * (clip.props.speed / 100);
  rightClip.updatedAt = Date.now();

  state.clips.push(rightClip); state.editsCount++;
  broadcastMsg({ type: 'CLIP_UPSERT', clip });
  broadcastMsg({ type: 'CLIP_UPSERT', clip: rightClip });
  renderTimelineClips();
}

// ---------- FERRAMENTAS & ATALHOS ----------
function setTool(t) {
  state.tool = t;
  $('toolSelect').classList.toggle('active', t === 'select');
  $('toolBlade').classList.toggle('active', t === 'blade');
  renderTimelineClips();
}
$('toolSelect').addEventListener('click', () => setTool('select'));
$('toolBlade').addEventListener('click', () => { setTool('blade'); showToast('Modo Corte: toque no clipe para dividir'); });
$('btnSnap').addEventListener('click', () => { state.snap = !state.snap; $('btnSnap').classList.toggle('active', state.snap); });
$('btnUndo').addEventListener('click', () => {
  if (!state.undoStack.length) return;
  state.clips = JSON.parse(state.undoStack.pop());
  renderTimelineClips(); syncInspectorFromClip(); renderPreviewFrame();
});
$('btnDeleteClip').addEventListener('click', deleteSelectedClip);

function deleteSelectedClip() {
  if (!state.selectedClipId) return;
  pushUndo();
  const id = state.selectedClipId;
  state.clips = state.clips.filter(c => c.id !== id);
  state.selectedClipId = null;
  broadcastMsg({ type: 'CLIP_DELETE', clipId: id });
  renderTimelineClips(); syncInspectorFromClip(); renderPreviewFrame();
}

window.addEventListener('keydown', (e) => {
  if (state.view !== 'editor') return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;

  if (e.code === 'Space') { e.preventDefault(); togglePlayback(); }
  else if (e.key === 'a' || e.key === 'A') setTool('select');
  else if (e.key === 'b' || e.key === 'B') setTool('blade');
  else if (e.key === '/') { e.preventDefault(); setChatVisible(true); $('editorChatInput').focus(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelectedClip();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
    const c = state.clips.find(x => x.id === state.selectedClipId);
    if (c) clipboardClip = JSON.parse(JSON.stringify(c));
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
    const c = state.clips.find(x => x.id === state.selectedClipId);
    if (c) { clipboardClip = JSON.parse(JSON.stringify(c)); deleteSelectedClip(); }
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardClip) {
    pushUndo();
    const pasted = JSON.parse(JSON.stringify(clipboardClip));
    pasted.id = (pasted.clipType === 'text' ? 'txt_' : 'clp_') + Math.random().toString(36).slice(2, 9);
    pasted.startTime = state.currentTime; pasted.updatedAt = Date.now();
    state.clips.push(pasted); state.selectedClipId = pasted.id;
    broadcastMsg({ type: 'CLIP_UPSERT', clip: pasted });
    renderTimelineClips(); syncInspectorFromClip();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    $('btnUndo').click();
  }
});

// ---------- INSPECTOR PANEL ----------
document.querySelectorAll('.insp-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.insp-tab').forEach(x => x.classList.remove('active'));
    tab.classList.add('active');
    $('tab-video').classList.toggle('hidden', tab.dataset.tab !== 'video');
    $('tab-info').classList.toggle('hidden', tab.dataset.tab !== 'info');
  });
});

function syncInspectorFromClip() {
  const clip = state.clips.find(c => c.id === state.selectedClipId);
  $('inspectorEmpty').classList.toggle('hidden', !!clip);
  $('inspectorContent').classList.toggle('hidden', !clip);
  if (!clip) return;

  const isText = clip.clipType === 'text';
  const asset = isText ? null : state.assets.find(a => a.id === clip.assetId);
  const isAudio = !isText && asset?.type === 'audio';

  $('inspTextSection')?.classList.toggle('hidden', !isText);
  $('inspCropSection')?.classList.toggle('hidden', isText || isAudio);
  $('inspChromaSection')?.classList.toggle('hidden', isText || isAudio);

  if (isText && clip.textProps) {
    const t = clip.textProps;
    $('inpTextContent').value = t.content;
    $('inpTextFont').value = t.font;
    $('rngTextSize').value = $('inpTextSize').value = t.size;
    $('inpTextColor').value = t.color;
    $('inpTextStroke').value = t.strokeColor;
    $('inpTextStrokeW').value = t.strokeWidth;
    $('inpTextBg').value = t.bgColor;
    $('rngTextBgOp').value = t.bgOpacity;
  }

  const p = clip.props;
  $('inpZoomX').value = p.zoomX; $('inpZoomY').value = p.zoomY;
  $('btnLinkZoom').classList.toggle('active', p.linkZoom);
  $('inpPosX').value = p.posX; $('inpPosY').value = p.posY;
  $('rngRot').value = $('inpRot').value = p.rotation;
  $('btnFlipH').classList.toggle('active', p.flipH);
  $('btnFlipV').classList.toggle('active', p.flipV);
  if ($('chkChroma')) $('chkChroma').checked = !!p.chromaEnabled;
  if ($('inpChromaColor')) $('inpChromaColor').value = p.chromaColor || '#00ff00';
  if ($('rngChromaSim')) $('rngChromaSim').value = $('inpChromaSim').value = p.chromaSimilarity ?? 35;
  if ($('rngChromaSmooth')) $('rngChromaSmooth').value = $('inpChromaSmooth').value = p.chromaSmoothness ?? 12;
  $('rngCropL').value = $('inpCropL').value = p.cropL;
  $('rngCropR').value = $('inpCropR').value = p.cropR;
  $('rngCropT').value = $('inpCropT').value = p.cropT;
  $('rngCropB').value = $('inpCropB').value = p.cropB;
  $('rngSpeed').value = $('inpSpeed').value = p.speed;
  $('rngVol').value = $('inpVol').value = p.volume;
  $('chkFreeze').checked = p.freeze;

  $('clipInfoBox').innerHTML = `
    <div class="stat-line"><span>Tipo</span><strong>${isText ? 'Texto' : asset?.type.toUpperCase()}</strong></div>
    <div class="stat-line"><span>Nome</span><strong>${escapeHtml(isText ? clip.textProps.content : asset?.name || '-')}</strong></div>
    <div class="stat-line"><span>Track</span><strong>${clip.trackId}</strong></div>
    <div class="stat-line"><span>Início / Duração</span><strong>${clip.startTime.toFixed(1)}s / ${clip.duration.toFixed(1)}s</strong></div>
    <div class="stat-line"><span>Editado por</span><strong>${escapeHtml(clip.editedBy?.name || '-')}</strong></div>
  `;
}

function updateSelectedClip(fn) {
  const clip = state.clips.find(c => c.id === state.selectedClipId);
  if (!clip) return;
  fn(clip);
  clip.updatedAt = Date.now();
  clip.editedBy = { name: userProfile.name, color: userProfile.color };
  state.editsCount++;
  broadcastMsg({ type: 'CLIP_UPSERT', clip });
  renderPreviewFrame();
}

// Eventos de Texto
$('inpTextContent')?.addEventListener('input', (e) => { updateSelectedClip(c => { if (c.textProps) c.textProps.content = e.target.value; }); renderTimelineClips(); });
$('inpTextFont')?.addEventListener('change', (e) => updateSelectedClip(c => { if (c.textProps) c.textProps.font = e.target.value; }));
$('rngTextSize')?.addEventListener('input', (e) => { $('inpTextSize').value = e.target.value; updateSelectedClip(c => { if (c.textProps) c.textProps.size = Number(e.target.value); }); });
$('inpTextSize')?.addEventListener('input', (e) => { $('rngTextSize').value = e.target.value; updateSelectedClip(c => { if (c.textProps) c.textProps.size = Number(e.target.value) || 40; }); });
$('inpTextColor')?.addEventListener('input', (e) => updateSelectedClip(c => { if (c.textProps) c.textProps.color = e.target.value; }));
$('inpTextStroke')?.addEventListener('input', (e) => updateSelectedClip(c => { if (c.textProps) c.textProps.strokeColor = e.target.value; }));
$('inpTextStrokeW')?.addEventListener('input', (e) => updateSelectedClip(c => { if (c.textProps) c.textProps.strokeWidth = Number(e.target.value) || 0; }));
$('inpTextBg')?.addEventListener('input', (e) => updateSelectedClip(c => { if (c.textProps) c.textProps.bgColor = e.target.value; }));
$('rngTextBgOp')?.addEventListener('input', (e) => updateSelectedClip(c => { if (c.textProps) c.textProps.bgOpacity = Number(e.target.value); }));

// Eventos de Chroma Key
const updateSelectedProp = (fn) => updateSelectedClip(c => fn(c.props));
$('chkChroma')?.addEventListener('change', (e) => { updateSelectedProp(p => p.chromaEnabled = e.target.checked); renderTimelineClips(); });
$('inpChromaColor')?.addEventListener('input', (e) => updateSelectedProp(p => p.chromaColor = e.target.value));
document.querySelectorAll('.chroma-preset').forEach(btn => {
  btn.addEventListener('click', () => {
    $('inpChromaColor').value = btn.dataset.color;
    $('chkChroma').checked = true;
    updateSelectedProp(p => { p.chromaEnabled = true; p.chromaColor = btn.dataset.color; });
    renderTimelineClips();
  });
});
$('btnResetChroma')?.addEventListener('click', () => {
  updateSelectedProp(p => { p.chromaEnabled = false; p.chromaColor = '#00ff00'; p.chromaSimilarity = 35; p.chromaSmoothness = 12; });
  syncInspectorFromClip(); renderTimelineClips();
});

// Transform / Crop / Speed
$('btnLinkZoom').addEventListener('click', () => { updateSelectedProp(p => p.linkZoom = !p.linkZoom); syncInspectorFromClip(); });
$('inpZoomX').addEventListener('input', (e) => updateSelectedProp(p => { p.zoomX = Number(e.target.value) || 0.1; if (p.linkZoom) { p.zoomY = p.zoomX; $('inpZoomY').value = p.zoomY; } }));
$('inpZoomY').addEventListener('input', (e) => updateSelectedProp(p => { p.zoomY = Number(e.target.value) || 0.1; if (p.linkZoom) { p.zoomX = p.zoomY; $('inpZoomX').value = p.zoomX; } }));
$('inpPosX').addEventListener('input', (e) => updateSelectedProp(p => p.posX = Number(e.target.value) || 0));
$('inpPosY').addEventListener('input', (e) => updateSelectedProp(p => p.posY = Number(e.target.value) || 0));

const bindDual = (rngId, inpId, key) => {
  if (!$(rngId) || !$(inpId)) return;
  $(rngId).addEventListener('input', (e) => { $(inpId).value = e.target.value; updateSelectedProp(p => p[key] = Number(e.target.value)); });
  $(inpId).addEventListener('input', (e) => { $(rngId).value = e.target.value; updateSelectedProp(p => p[key] = Number(e.target.value)); });
};
bindDual('rngRot', 'inpRot', 'rotation');
bindDual('rngChromaSim', 'inpChromaSim', 'chromaSimilarity');
bindDual('rngChromaSmooth', 'inpChromaSmooth', 'chromaSmoothness');
bindDual('rngCropL', 'inpCropL', 'cropL');
bindDual('rngCropR', 'inpCropR', 'cropR');
bindDual('rngCropT', 'inpCropT', 'cropT');
bindDual('rngCropB', 'inpCropB', 'cropB');
bindDual('rngSpeed', 'inpSpeed', 'speed');
bindDual('rngVol', 'inpVol', 'volume');

$('btnFlipH').addEventListener('click', () => { updateSelectedProp(p => p.flipH = !p.flipH); syncInspectorFromClip(); });
$('btnFlipV').addEventListener('click', () => { updateSelectedProp(p => p.flipV = !p.flipV); syncInspectorFromClip(); });
$('chkFreeze').addEventListener('change', (e) => updateSelectedProp(p => p.freeze = e.target.checked));
$('btnResetTransform').addEventListener('click', () => { updateSelectedProp(p => { p.zoomX = 1; p.zoomY = 1; p.posX = 0; p.posY = 0; p.rotation = 0; p.flipH = false; p.flipV = false; }); syncInspectorFromClip(); });
$('btnResetCrop').addEventListener('click', () => { updateSelectedProp(p => { p.cropL = 0; p.cropR = 0; p.cropT = 0; p.cropB = 0; }); syncInspectorFromClip(); });
$('btnResetSpeed').addEventListener('click', () => { updateSelectedProp(p => { p.speed = 100; p.volume = 100; p.freeze = false; }); syncInspectorFromClip(); });

// ---------- PROCESSAMENTO CHROMA KEY ----------
function hexToRgb(hex) {
  const clean = (hex || '#00ff00').replace('#', '');
  return {
    r: parseInt(clean.substring(0, 2), 16) || 0,
    g: parseInt(clean.substring(2, 4), 16) || 0,
    b: parseInt(clean.substring(4, 6), 16) || 0
  };
}

function applyChromaKey(sourceDrawable, srcW, srcH, props, isExporting) {
  const maxW = isExporting ? 960 : 480;
  const scale = srcW > maxW ? (maxW / srcW) : 1;
  const cw = Math.max(1, Math.round(srcW * scale));
  const ch = Math.max(1, Math.round(srcH * scale));
  if (chromaCanvas.width !== cw || chromaCanvas.height !== ch) {
    chromaCanvas.width = cw;
    chromaCanvas.height = ch;
  }
  chromaCtx.clearRect(0, 0, cw, ch);
  chromaCtx.drawImage(sourceDrawable, 0, 0, cw, ch);

  const imgData = chromaCtx.getImageData(0, 0, cw, ch);
  const d = imgData.data;
  const target = hexToRgb(props.chromaColor);
  const sim = (props.chromaSimilarity ?? 35) * 2.55;
  const smooth = (props.chromaSmoothness ?? 12) * 2.55;
  const simEnd = sim + smooth;

  for (let i = 0; i < d.length; i += 4) {
    const dr = d[i] - target.r;
    const dg = d[i + 1] - target.g;
    const db = d[i + 2] - target.b;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist < sim) d[i + 3] = 0;
    else if (smooth > 0 && dist < simEnd) d[i + 3] = Math.round(d[i + 3] * ((dist - sim) / smooth));
  }
  chromaCtx.putImageData(imgData, 0, 0);
  return chromaCanvas;
}

// ---------- ENGINE DE PLAYBACK ----------
let isExportingNow = false;

function getOrCreateMediaEl(clip, asset) {
  let entry = mediaCache.get(clip.id);
  if (entry) return entry;
  if (asset.type === 'image' || asset.type === 'gif') {
    const img = new Image(); img.src = asset.url;
    entry = { el: img, type: asset.type };
  } else {
    const el = document.createElement(asset.type);
    el.src = asset.url; el.crossOrigin = 'anonymous'; el.preload = 'auto';
    el.playsInline = true; el.setAttribute('playsinline', '');
    ensureAudioCtx();
    const src = audioCtx.createMediaElementSource(el);
    const gain = audioCtx.createGain();
    src.connect(gain); gain.connect(masterGain);
    entry = { el, type: asset.type, gain };
  }
  mediaCache.set(clip.id, entry);
  return entry;
}

$('btnPlayPause').addEventListener('click', togglePlayback);

function togglePlayback() {
  ensureAudioCtx();
  state.isPlaying = !state.isPlaying;
  $('btnPlayPause').textContent = state.isPlaying ? '⏸' : '▶';
  if (state.isPlaying) {
    if (state.currentTime >= state.lobbyConfig.timeline) state.currentTime = 0;
    lastRafTime = performance.now();
    rafLoop(lastRafTime);
  } else { cancelAnimationFrame(rafId); pauseAllMedia(); }
}

function pauseAllMedia() {
  mediaCache.forEach(entry => {
    if (entry.type !== 'image' && entry.type !== 'gif' && !entry.el.paused) entry.el.pause();
  });
}

function rafLoop(now) {
  if (!state.isPlaying) return;
  const dt = (now - lastRafTime) / 1000;
  lastRafTime = now;
  state.currentTime += dt;
  if (state.currentTime >= state.lobbyConfig.timeline) {
    state.currentTime = state.lobbyConfig.timeline;
    state.isPlaying = false;
    $('btnPlayPause').textContent = '▶';
    pauseAllMedia(); updatePlayheadUI(); renderPreviewFrame();
    return;
  }
  updatePlayheadUI(); renderPreviewFrame();
  rafId = requestAnimationFrame(rafLoop);
}

function getGifDrawable(clip, asset) {
  if (!asset.gifFrames || !asset.gifFrames.length) return null;
  const speed = clip.props.freeze ? 0 : (clip.props.speed / 100);
  const elapsedMs = Math.max(0, (state.currentTime - clip.startTime) * speed * 1000) % asset.gifTotalMs;
  for (let i = asset.gifFrames.length - 1; i >= 0; i--) {
    if (elapsedMs >= asset.gifFrames[i].startMs) return asset.gifFrames[i].canvas;
  }
  return asset.gifFrames[0].canvas;
}

function renderPreviewFrame() {
  const canvas = $('previewCanvas');
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;

  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(W / 1280, H / 720);
  const LW = 1280, LH = 720;

  const activeClips = state.clips.filter(c => state.currentTime >= c.startTime && state.currentTime < c.startTime + c.duration);
  mediaCache.forEach((entry, cid) => {
    if (entry.type !== 'image' && entry.type !== 'gif' && !activeClips.some(c => c.id === cid)) {
      if (!entry.el.paused) entry.el.pause();
    }
  });

  const videoClips = activeClips.filter(c => c.trackId.startsWith('V')).sort((a, b) => Number(a.trackId.slice(1)) - Number(b.trackId.slice(1)));
  const audioClips = activeClips.filter(c => c.trackId.startsWith('A'));

  [...videoClips, ...audioClips].forEach(clip => {
    if (clip.clipType === 'text') return;
    const asset = state.assets.find(a => a.id === clip.assetId);
    if (!asset || asset.type === 'image' || asset.type === 'gif') return;
    const entry = getOrCreateMediaEl(clip, asset);
    const speed = clip.props.freeze ? 0.0001 : (clip.props.speed / 100);
    const targetMediaTime = clip.props.freeze ? clip.sourceOffset : clip.sourceOffset + (state.currentTime - clip.startTime) * speed;
    entry.el.playbackRate = Math.min(4, Math.max(0.25, speed));
    if (entry.gain) entry.gain.gain.value = (clip.props.volume / 100) * (state.lobbyConfig.maxVol / 100);
    if (Math.abs(entry.el.currentTime - targetMediaTime) > 0.22) {
      try { entry.el.currentTime = Math.min(entry.el.duration || 999, Math.max(0, targetMediaTime)); } catch {}
    }
    if (state.isPlaying && !clip.props.freeze && entry.el.paused) entry.el.play().catch(() => {});
  });

  videoClips.forEach(clip => {
    const p = clip.props;

    if (clip.clipType === 'text' && clip.textProps) {
      const t = clip.textProps;
      ctx.save();
      ctx.translate(LW / 2 + p.posX, LH / 2 + p.posY);
      ctx.rotate((p.rotation * Math.PI) / 180);
      ctx.scale(p.flipH ? -p.zoomX : p.zoomX, p.flipV ? -p.zoomY : p.zoomY);
      ctx.font = `900 ${t.size}px ${t.font}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const lines = (t.content || '').split('\n');
      const lineHeight = t.size * 1.15;
      const totalH = lines.length * lineHeight;
      if (t.bgOpacity > 0) {
        const maxW = Math.max(...lines.map(l => ctx.measureText(l).width), 40);
        ctx.save(); ctx.globalAlpha = t.bgOpacity / 100; ctx.fillStyle = t.bgColor;
        ctx.fillRect(-maxW / 2 - 20, -totalH / 2 - 12, maxW + 40, totalH + 24); ctx.restore();
      }
      lines.forEach((line, i) => {
        const y = -totalH / 2 + lineHeight * (i + 0.5);
        if (t.strokeWidth > 0) { ctx.lineWidth = t.strokeWidth; ctx.lineJoin = 'round'; ctx.strokeStyle = t.strokeColor; ctx.strokeText(line, 0, y); }
        ctx.fillStyle = t.color; ctx.fillText(line, 0, y);
      });
      ctx.restore();
      return;
    }

    const asset = state.assets.find(a => a.id === clip.assetId);
    if (!asset) return;
    const entry = getOrCreateMediaEl(clip, asset);
    let drawable = asset.type === 'gif' ? (getGifDrawable(clip, asset) || entry.el) : entry.el;
    const mediaW = drawable.videoWidth || drawable.naturalWidth || drawable.width;
    const mediaH = drawable.videoHeight || drawable.naturalHeight || drawable.height;
    if (!mediaW || !mediaH) return;

    if (p.chromaEnabled) {
      try { drawable = applyChromaKey(drawable, mediaW, mediaH, p, isExportingNow); } catch {}
    }

    const scale = Math.min(LW / mediaW, LH / mediaH);
    const drawW = mediaW * scale, drawH = mediaH * scale;
    ctx.save();
    ctx.translate(LW / 2 + p.posX, LH / 2 + p.posY);
    ctx.rotate((p.rotation * Math.PI) / 180);
    ctx.scale(p.flipH ? -p.zoomX : p.zoomX, p.flipV ? -p.zoomY : p.zoomY);

    const cl = (p.cropL / 100) * drawW, cr = (p.cropR / 100) * drawW;
    const ct = (p.cropT / 100) * drawH, cb = (p.cropB / 100) * drawH;
    ctx.beginPath();
    ctx.rect(-drawW / 2 + cl, -drawH / 2 + ct, Math.max(1, drawW - cl - cr), Math.max(1, drawH - ct - cb));
    ctx.clip();

    ctx.drawImage(drawable, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  });

  ctx.restore();
}

// ---------- RENDERIZAÇÃO HD / FULL HD / 60FPS ----------
$('btnFinishRender').addEventListener('click', () => $('modalRenderOpts').classList.remove('hidden'));
$('btnConfirmRender').addEventListener('click', () => {
  const quality = $('renderQualitySelect').value;
  const useLimiter = $('chkAudioLimiter').checked;
  $('modalRenderOpts').classList.add('hidden');
  broadcastMsg({ type: 'FINISH_RENDER' });
  startBrowserRender(quality, useLimiter);
});

async function startBrowserRender(quality = '1080_30', useLimiter = true) {
  state.isPlaying = false; pauseAllMedia(); clearInterval(matchTimerInterval);
  if (state.isHost && state.lobbyConfig.isPublic) {
    mqttClient?.publish(`editmash2/public_lobbies/${state.lobbyCode}`, '');
    window._globalBc?.postMessage({ type: 'PUB_REMOVE', code: state.lobbyCode });
  }
  switchView('results');

  $('resTitle').textContent = state.lobbyConfig.name;
  $('statPlayers').textContent = state.players.length;
  $('statTimeline').textContent = formatDurationBadge(state.lobbyConfig.timeline);
  $('statEdits').textContent = state.editsCount;
  $('resPlayersList').innerHTML = state.players.map(p => `<div class="player-tile"><span class="user-avatar" style="background:${p.color}">${avatarInnerHtml(p)}</span>${escapeHtml(p.name)}</div>`).join('');

  $('renderProgressBox').classList.remove('hidden');
  $('resultVideoPlayer').classList.add('hidden');
  $('btnDownloadResult').classList.add('hidden');

  ensureAudioCtx();
  if (limiterNode) limiterNode.threshold.value = useLimiter ? -6 : 0;

  const canvas = $('previewCanvas');
  const origW = canvas.width, origH = canvas.height;
  let targetW = 1280, targetH = 720, fps = 30, vBitrate = 5_000_000;
  if (quality === '1080_30') { targetW = 1920; targetH = 1080; fps = 30; vBitrate = 8_000_000; }
  else if (quality === '720_60') { targetW = 1280; targetH = 720; fps = 60; vBitrate = 6_500_000; }

  canvas.width = targetW; canvas.height = targetH;
  isExportingNow = true;
  state.currentTime = 0;
  renderPreviewFrame();
  await new Promise(r => setTimeout(r, 150));

  const videoStream = canvas.captureStream(fps);
  const combined = new MediaStream([...videoStream.getVideoTracks(), ...renderDest.stream.getAudioTracks()]);
  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  const mimeType = candidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
  const recOpts = { videoBitsPerSecond: vBitrate, audioBitsPerSecond: 192_000 };
  if (mimeType) recOpts.mimeType = mimeType;

  const recorder = new MediaRecorder(combined, recOpts);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };

  recorder.onstop = () => {
    isExportingNow = false;
    canvas.width = origW; canvas.height = origH;
    const finalType = mimeType || 'video/webm';
    const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: finalType });
    const url = URL.createObjectURL(blob);

    $('renderProgressBox').classList.add('hidden');
    $('resultVideoPlayer').src = url;
    $('resultVideoPlayer').classList.remove('hidden');
    $('btnDownloadResult').href = url;
    $('btnDownloadResult').download = `editmash2-render.${ext}`;
    $('btnDownloadResult').classList.remove('hidden');

    state.library.unshift({ id: 'lib_' + Date.now(), title: state.lobbyConfig.name, url, likes: 1, players: state.players.length, edits: state.editsCount });
  };

  state.isPlaying = true;
  recorder.start(200);
  const startWall = performance.now();
  const totalSec = state.lobbyConfig.timeline;

  function renderStep(now) {
    const elapsed = (now - startWall) / 1000;
    state.currentTime = Math.min(totalSec, elapsed);
    const pct = Math.min(100, Math.round((elapsed / totalSec) * 100));
    $('renderStatusText').textContent = `Renderizando ${targetH}p ${fps}fps... ${pct}% (${elapsed.toFixed(1)}s / ${totalSec}s)`;
    $('renderProgressFill').style.width = `${pct}%`;
    renderPreviewFrame();
    if (elapsed < totalSec) requestAnimationFrame(renderStep);
    else { state.isPlaying = false; pauseAllMedia(); recorder.stop(); }
  }
  requestAnimationFrame(renderStep);
}

$('btnBackToHomeFromResults').addEventListener('click', () => { cleanupNetwork(); switchView('home'); });

// ---------- LIBRARY ----------
document.querySelectorAll('.pill').forEach(p => {
  p.addEventListener('click', () => {
    document.querySelectorAll('.pill').forEach(x => x.classList.remove('active'));
    p.classList.add('active');
    renderLibrary(p.dataset.sort);
  });
});

function renderLibrary(sortBy) {
  const grid = $('libraryGrid');
  if (!state.library.length) {
    grid.innerHTML = '<div class="empty-state">Nenhum vídeo renderizado nesta sessão ainda.</div>';
    return;
  }
  const list = [...state.library].sort((a, b) => sortBy === 'popular' ? b.likes - a.likes : 0);
  grid.innerHTML = '';
  list.forEach(item => {
    const card = document.createElement('div');
    card.className = 'lib-card';
    card.innerHTML = `
      <video src="${item.url}" controls playsinline></video>
      <div class="lib-card-body">
        <div><strong>${escapeHtml(item.title)}</strong><div class="subtext">👥 ${item.players} • ✂ ${item.edits} edits</div></div>
        <button class="pill">♥ ${item.likes}</button>
      </div>
    `;
    card.querySelector('button').addEventListener('click', (e) => { item.likes++; e.target.textContent = `♥ ${item.likes}`; });
    grid.appendChild(card);
  });
}
