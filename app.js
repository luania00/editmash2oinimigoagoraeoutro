// ============================================================
// EditMash — Mobile + Desktop Serverless (GitHub Pages Ready)
// ============================================================

const $ = (id) => document.getElementById(id);

const userProfile = JSON.parse(localStorage.getItem('editmash_profile') || 'null') || {
  id: 'u_' + Math.random().toString(36).slice(2, 8),
  name: 'Editor_' + Math.floor(100 + Math.random() * 899),
  color: ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c'][Math.floor(Math.random() * 5)]
};

function saveProfile() {
  localStorage.setItem('editmash_profile', JSON.stringify(userProfile));
  $('uiUserName').textContent = userProfile.name;
  $('uiUserAvatar').textContent = userProfile.name[0].toUpperCase();
  $('uiUserAvatar').style.background = userProfile.color;
}
saveProfile();

const PRESET_LOBBIES = [
  { name: 'Quick Chaos', timeline: 15, duration: 2, tracks: 4, maxVol: 150 },
  { name: 'Precision Cut', timeline: 30, duration: 5, tracks: 3, maxVol: 100 },
  { name: 'Layer Madness', timeline: 30, duration: 3, tracks: 6, maxVol: 150 },
  { name: 'Spotify Premium', timeline: 30, duration: 4, tracks: 4, maxVol: 100 }
];

let state = {
  view: 'home',
  isHost: false,
  lobbyCode: '',
  lobbyConfig: { name: 'Quick Chaos', timeline: 30, duration: 3, tracks: 4, maxVol: 100 },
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
  library: []
};

let clipboardClip = null;
let peer = null;
let hostConn = null;
let clientConns = [];
let bc = null;
let matchTimerInterval = null;
let rafId = null;
let lastRafTime = 0;

const mediaCache = new Map();
let audioCtx = null;
let masterGain = null;
let renderDest = null;

function ensureAudioCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    renderDest = audioCtx.createMediaStreamDestination();
    masterGain.connect(audioCtx.destination);
    masterGain.connect(renderDest);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

// Desbloqueia AudioContext no primeiro toque (obrigatório em iOS/Android)
window.addEventListener('pointerdown', () => {
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}, { passive: true });

function showToast(msg) {
  const t = $('mobileToast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => t.classList.add('hidden'), 1800);
}

// ---------- NAVEGAÇÃO ----------
function switchView(viewName) {
  state.view = viewName;
  ['home', 'library', 'waiting', 'editor', 'results'].forEach(v => {
    $(`view-${v}`).classList.toggle('hidden', v !== viewName);
  });
  $('mainNavLinks').classList.toggle('hidden', ['waiting', 'editor', 'results'].includes(viewName));
  $('matchHeaderInfo').classList.toggle('hidden', viewName !== 'editor');
  $('btnFinishRender').classList.toggle('hidden', !(viewName === 'editor' && state.isHost));
  $('btnLeaveMatch').classList.toggle('hidden', !['waiting', 'editor'].includes(viewName));

  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.view === 'library') renderLibrary('recent');
    switchView(btn.dataset.view);
  });
});
$('btnHome').addEventListener('click', () => {
  if (state.view === 'home' || state.view === 'library') switchView('home');
});

// ---------- CONTROLES MOBILE (GAVETAS) ----------
$('btnToggleInspMobile').addEventListener('click', () => {
  $('inspectorPane').classList.toggle('mobile-open');
  $('mediaDeckWrapper').classList.remove('mobile-open');
  $('editorChatBox').classList.remove('mobile-open');
});
$('btnCloseInspectorMobile').addEventListener('click', () => $('inspectorPane').classList.remove('mobile-open'));

$('btnToggleDeckMobile').addEventListener('click', () => {
  const open = $('mediaDeckWrapper').classList.toggle('mobile-open');
  $('btnToggleDeckMobile').classList.toggle('active', open);
  $('inspectorPane').classList.remove('mobile-open');
  $('editorChatBox').classList.remove('mobile-open');
});

$('btnToggleChatMobile').addEventListener('click', () => {
  const open = $('editorChatBox').classList.toggle('mobile-open');
  $('btnToggleChatMobile').classList.toggle('active', open);
  if (open) $('chatUnreadDot').classList.add('hidden');
  $('inspectorPane').classList.remove('mobile-open');
  $('mediaDeckWrapper').classList.remove('mobile-open');
});
$('btnCloseChatMobile').addEventListener('click', () => {
  $('editorChatBox').classList.remove('mobile-open');
  $('btnToggleChatMobile').classList.remove('active');
});

// ---------- LOBBIES NA HOME ----------
function renderHomeLobbies() {
  const grid = $('lobbiesGrid');
  grid.innerHTML = '';
  PRESET_LOBBIES.forEach(p => {
    const card = document.createElement('div');
    card.className = 'lobby-card';
    card.innerHTML = `
      <div class="lobby-card-top">
        <div class="lobby-title">${p.name}</div>
        <span class="lobby-code">PRESET</span>
      </div>
      <div class="lobby-specs">
        <span>⏱ ${p.timeline}s</span>
        <span>🕒 ${p.duration}m</span>
        <span>🎞 ${p.tracks}V/${Math.max(2, p.tracks - 1)}A</span>
        <span>🔊 ${p.maxVol}%</span>
      </div>
      <button class="btn btn-primary btn-sm">Hospedar esta sala</button>
    `;
    card.querySelector('button').addEventListener('click', () => hostNewLobby(p));
    grid.appendChild(card);
  });
}
renderHomeLobbies();

// ---------- MODAIS ----------
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
});

$('btnEditProfile').addEventListener('click', () => {
  $('profNameInput').value = userProfile.name;
  $('profColorInput').value = userProfile.color;
  $('modalProfile').classList.remove('hidden');
});
$('formProfile').addEventListener('submit', (e) => {
  e.preventDefault();
  userProfile.name = $('profNameInput').value.trim() || 'Editor';
  userProfile.color = $('profColorInput').value;
  saveProfile();
  $('modalProfile').classList.add('hidden');
});

$('btnOpenCreate').addEventListener('click', () => $('modalCreate').classList.remove('hidden'));
$('btnOpenJoin').addEventListener('click', () => {
  $('joinErrorMsg').textContent = '';
  $('modalJoin').classList.remove('hidden');
});

let selectedTimelineSec = 30;
document.querySelectorAll('#crtTimelineGroup .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#crtTimelineGroup .seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    selectedTimelineSec = Number(b.dataset.val);
  });
});
$('crtDuration').addEventListener('input', (e) => $('lblCrtDuration').textContent = `${e.target.value} min`);
$('crtTracks').addEventListener('input', (e) => $('lblCrtTracks').textContent = `${e.target.value}V / ${Math.max(2, e.target.value - 1)}A`);
$('crtVol').addEventListener('input', (e) => $('lblCrtVol').textContent = `${e.target.value}%`);

$('formCreateLobby').addEventListener('submit', (e) => {
  e.preventDefault();
  $('modalCreate').classList.add('hidden');
  hostNewLobby({
    name: $('crtName').value.trim() || 'EditMash Room',
    timeline: selectedTimelineSec,
    duration: Number($('crtDuration').value),
    tracks: Number($('crtTracks').value),
    maxVol: Number($('crtVol').value)
  });
});

$('formJoinLobby').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('joinCodeInput').value.trim().toUpperCase();
  if (!code) return;
  joinExistingLobby(code);
});

// ---------- REDE P2P ----------
function cleanupNetwork() {
  if (peer) { try { peer.destroy(); } catch {} peer = null; }
  if (bc) { try { bc.close(); } catch {} bc = null; }
  clientConns = [];
  hostConn = null;
  clearInterval(matchTimerInterval);
}

function resetMatchState(config, code, isHost) {
  state.isHost = isHost;
  state.lobbyCode = code;
  state.lobbyConfig = { ...config };
  state.players = [{ ...userProfile, isHost }];
  state.assets = [];
  state.clips = [];
  state.undoStack = [];
  state.selectedClipId = null;
  state.currentTime = 0;
  state.isPlaying = false;
  state.editsCount = 0;
  state.matchSecondsLeft = config.duration * 60;
  mediaCache.clear();
  $('waitChatMessages').innerHTML = '';
  $('editorChatLog').innerHTML = '';
}

function broadcastMsg(msg, excludePeerId = null) {
  if (bc) bc.postMessage({ senderId: userProfile.id, msg });
  if (state.isHost) {
    clientConns.forEach(c => {
      if (c.open && c.peer !== excludePeerId) c.send(msg);
    });
  } else if (hostConn && hostConn.open) {
    hostConn.send(msg);
  }
}

function hostNewLobby(config) {
  cleanupNetwork();
  const code = Math.random().toString(36).substring(2, 8).toUpperCase();
  resetMatchState(config, code, true);

  bc = new BroadcastChannel('editmash_' + code);
  bc.onmessage = (ev) => {
    if (ev.data.senderId !== userProfile.id) handleNetworkMessage(ev.data.msg);
  };

  if (window.Peer) {
    peer = new Peer('editmash-v1-' + code);
    peer.on('connection', (conn) => {
      clientConns.push(conn);
      conn.on('data', (data) => {
        handleNetworkMessage(data);
        clientConns.forEach(other => {
          if (other.open && other.peer !== conn.peer) other.send(data);
        });
      });
      conn.on('open', () => {
        conn.send({
          type: 'SYNC_FULL',
          config: state.lobbyConfig,
          players: state.players,
          clips: state.clips,
          view: state.view
        });
        state.assets.forEach(a => {
          conn.send({ type: 'ASSET_ADD', asset: { id: a.id, name: a.name, assetType: a.type, mime: a.mime, duration: a.duration, buffer: a.arrayBuffer } });
        });
      });
    });
  }

  openWaitingRoom();
}

function joinExistingLobby(code) {
  cleanupNetwork();
  resetMatchState({ name: 'Conectando...', timeline: 30, duration: 3, tracks: 4, maxVol: 100 }, code, false);
  $('joinErrorMsg').textContent = 'Conectando...';

  bc = new BroadcastChannel('editmash_' + code);
  bc.onmessage = (ev) => {
    if (ev.data.senderId !== userProfile.id) handleNetworkMessage(ev.data.msg);
  };
  bc.postMessage({ senderId: userProfile.id, msg: { type: 'PLAYER_JOIN', player: { ...userProfile, isHost: false } } });

  if (window.Peer) {
    peer = new Peer();
    peer.on('open', () => {
      hostConn = peer.connect('editmash-v1-' + code, { reliable: true });
      const timeout = setTimeout(() => {
        if (!hostConn.open) $('joinErrorMsg').textContent = 'Sala não encontrada (verifique o código).';
      }, 6000);

      hostConn.on('open', () => {
        clearTimeout(timeout);
        $('modalJoin').classList.add('hidden');
        hostConn.send({ type: 'PLAYER_JOIN', player: { ...userProfile, isHost: false } });
        openWaitingRoom();
      });
      hostConn.on('data', (data) => handleNetworkMessage(data));
    });
  } else {
    $('modalJoin').classList.add('hidden');
    openWaitingRoom();
  }
}

function handleNetworkMessage(msg) {
  if (!msg || !msg.type) return;

  switch (msg.type) {
    case 'PLAYER_JOIN':
      if (!state.players.some(p => p.id === msg.player.id)) {
        state.players.push(msg.player);
        renderWaitingPlayers();
        if (state.isHost) broadcastMsg({ type: 'PLAYERS_LIST', players: state.players });
      }
      break;

    case 'PLAYERS_LIST':
      state.players = msg.players;
      renderWaitingPlayers();
      $('hdrPlayersCount').textContent = `👥 ${state.players.length}`;
      break;

    case 'SYNC_FULL':
      state.lobbyConfig = msg.config;
      state.players = msg.players;
      if (!state.players.some(p => p.id === userProfile.id)) state.players.push({ ...userProfile, isHost: false });
      state.clips = msg.clips || [];
      renderWaitingRoomDetails();
      if (msg.view === 'editor') enterEditorView();
      break;

    case 'START_MATCH':
      enterEditorView();
      break;

    case 'CHAT':
      appendChatMessage(msg.sender, msg.color, msg.text);
      if (state.view === 'editor' && !$('editorChatBox').classList.contains('mobile-open')) {
        $('chatUnreadDot').classList.remove('hidden');
      }
      break;

    case 'ASSET_ADD': {
      const a = msg.asset;
      if (!state.assets.some(x => x.id === a.id)) {
        const blob = new Blob([a.buffer], { type: a.mime });
        const url = URL.createObjectURL(blob);
        state.assets.push({ id: a.id, name: a.name, type: a.assetType, mime: a.mime, url, duration: a.duration, arrayBuffer: a.buffer });
        renderMediaDeck();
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
      break;
    }

    case 'CLIP_DELETE':
      state.clips = state.clips.filter(c => c.id !== msg.clipId);
      if (state.selectedClipId === msg.clipId) {
        state.selectedClipId = null;
        syncInspectorFromClip();
      }
      renderTimelineClips();
      break;

    case 'FINISH_RENDER':
      if (!state.isHost) startBrowserRender();
      break;
  }
}

// ---------- SALA DE ESPERA ----------
function openWaitingRoom() {
  switchView('waiting');
  renderWaitingRoomDetails();
}

function renderWaitingRoomDetails() {
  $('waitLobbyName').textContent = state.lobbyConfig.name;
  $('waitLobbyCode').textContent = state.lobbyCode;
  $('waitModifiers').innerHTML = `
    <span class="mod-chip">⏱ Timeline: ${state.lobbyConfig.timeline}s</span>
    <span class="mod-chip">🕒 Partida: ${state.lobbyConfig.duration}m</span>
    <span class="mod-chip">🎞 ${state.lobbyConfig.tracks}V / ${Math.max(2, state.lobbyConfig.tracks - 1)}A</span>
    <span class="mod-chip">🔊 ${state.lobbyConfig.maxVol}%</span>
  `;
  $('btnStartMatch').classList.toggle('hidden', !state.isHost);
  $('waitHostNotice').classList.toggle('hidden', state.isHost);
  renderWaitingPlayers();
}

function renderWaitingPlayers() {
  $('waitPlayerCount').textContent = state.players.length;
  $('hdrPlayersCount').textContent = `👥 ${state.players.length}`;
  $('waitPlayersGrid').innerHTML = state.players.map(p => `
    <div class="player-tile">
      <span class="user-avatar" style="background:${p.color}">${p.name[0].toUpperCase()}</span>
      <span>${p.name} ${p.isHost ? '👑' : ''}</span>
    </div>
  `).join('');
}

$('btnCopyCode').addEventListener('click', () => {
  navigator.clipboard?.writeText(state.lobbyCode);
  $('waitLobbyCode').textContent = 'COPIADO!';
  setTimeout(() => $('waitLobbyCode').textContent = state.lobbyCode, 1200);
});

$('btnStartMatch').addEventListener('click', () => {
  broadcastMsg({ type: 'START_MATCH' });
  enterEditorView();
});

$('btnLeaveMatch').addEventListener('click', () => {
  cleanupNetwork();
  state.isPlaying = false;
  switchView('home');
});

// ---------- CHAT ----------
function appendChatMessage(sender, color, text) {
  const html = `<div><strong style="color:${color}">${sender}:</strong> ${escapeHtml(text)}</div>`;
  $('waitChatMessages').insertAdjacentHTML('beforeend', html);
  $('waitChatMessages').scrollTop = $('waitChatMessages').scrollHeight;

  const log = $('editorChatLog');
  log.insertAdjacentHTML('beforeend', html);
  log.scrollTop = log.scrollHeight;
  $('editorChatBox').classList.add('active-msg');
  clearTimeout(window._chatFadeTimeout);
  window._chatFadeTimeout = setTimeout(() => $('editorChatBox').classList.remove('active-msg'), 3500);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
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
  $('hdrPlayersCount').textContent = `👥 ${state.players.length}`;
  if (window.innerWidth <= 820) $('mediaDeckWrapper').classList.add('mobile-open');
  buildTimelineStructure();
  renderMediaDeck();
  renderTimelineClips();
  startMatchTimer();
  renderPreviewFrame();
}

function startMatchTimer() {
  clearInterval(matchTimerInterval);
  updateTimerDisplay();
  matchTimerInterval = setInterval(() => {
    state.matchSecondsLeft--;
    updateTimerDisplay();
    if (state.matchSecondsLeft <= 0) {
      clearInterval(matchTimerInterval);
      if (state.isHost) {
        broadcastMsg({ type: 'FINISH_RENDER' });
        startBrowserRender();
      }
    }
  }, 1000);
}

function updateTimerDisplay() {
  const m = Math.floor(Math.max(0, state.matchSecondsLeft) / 60);
  const s = Math.max(0, state.matchSecondsLeft) % 60;
  $('hdrMatchTimer').textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ---------- UPLOAD & DECK DE CARTAS (POINTER TOUCH + DESKTOP) ----------
$('fileUploadInput').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files);
  for (const file of files) {
    if (state.assets.length >= 20) break;
    await addLocalMediaFile(file);
  }
  e.target.value = '';
});

async function addLocalMediaFile(file) {
  const assetType = file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'image';
  const buffer = await file.arrayBuffer();
  const url = URL.createObjectURL(file);
  let duration = 5;

  if (assetType === 'video' || assetType === 'audio') {
    duration = await new Promise((resolve) => {
      const el = document.createElement(assetType);
      el.preload = 'metadata';
      el.playsInline = true;
      el.onloadedmetadata = () => resolve(Math.min(el.duration || 5, state.lobbyConfig.timeline));
      el.onerror = () => resolve(5);
      el.src = url;
    });
  }

  const asset = {
    id: 'ast_' + Math.random().toString(36).slice(2, 9),
    name: file.name,
    type: assetType,
    mime: file.type,
    url,
    duration,
    arrayBuffer: buffer
  };
  state.assets.push(asset);
  renderMediaDeck();
  showToast(`"${file.name.slice(0, 16)}" adicionado! Toque para pôr na timeline.`);

  if (buffer.byteLength < 15 * 1024 * 1024) {
    broadcastMsg({
      type: 'ASSET_ADD',
      asset: { id: asset.id, name: asset.name, assetType: asset.type, mime: asset.mime, duration: asset.duration, buffer }
    });
  }
}

function renderMediaDeck() {
  const deck = $('mediaDeck');
  deck.innerHTML = '';
  $('deckCounter').textContent = `${state.assets.length}/20`;

  const total = state.assets.length;
  state.assets.forEach((asset, idx) => {
    const card = document.createElement('div');
    card.className = 'media-card';
    const angle = (idx - (total - 1) / 2) * 3.5;
    card.style.transform = `rotate(${angle}deg)`;

    let thumbHtml = '🎵';
    if (asset.type === 'image') thumbHtml = `<img src="${asset.url}" />`;
    else if (asset.type === 'video') thumbHtml = `<video src="${asset.url}#t=0.5" muted playsinline></video>`;

    card.innerHTML = `
      <div class="media-card-thumb">${thumbHtml}</div>
      <div class="media-card-name">${asset.name}</div>
      <span class="media-card-badge badge-${asset.type}">${asset.type}</span>
    `;

    // Sistema unificado Pointer Events (funciona igual com mouse ou dedo!)
    card.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      let ghost = null;
      let moved = false;

      const onMove = (me) => {
        const dist = Math.hypot(me.clientX - startX, me.clientY - startY);
        if (dist > 10 && !moved) {
          moved = true;
          ghost = card.cloneNode(true);
          ghost.classList.add('drag-ghost');
          document.body.appendChild(ghost);
        }
        if (ghost) {
          ghost.style.left = (me.clientX - 38) + 'px';
          ghost.style.top = (me.clientY - 52) + 'px';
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
              if (window.innerWidth <= 820) {
                $('mediaDeckWrapper').classList.remove('mobile-open');
                $('btnToggleDeckMobile').classList.remove('active');
              }
            }
          }
        } else if (!moved) {
          // Toque rápido no celular = adiciona direto no playhead!
          const targetTrack = asset.type === 'audio' ? 'A1' : 'V1';
          createClipFromAsset(asset, targetTrack, state.currentTime);
          showToast(`Inserido em ${targetTrack}`);
          if (window.innerWidth <= 820) {
            $('mediaDeckWrapper').classList.remove('mobile-open');
            $('btnToggleDeckMobile').classList.remove('active');
          }
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    deck.appendChild(card);
  });
}

// ---------- TIMELINE ----------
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
  const totalWidth = state.lobbyConfig.timeline * state.pxPerSec + 120;

  const hdr = $('trackHeaders');
  hdr.innerHTML = '<div class="ruler-corner"></div>';
  tracks.forEach(t => {
    hdr.insertAdjacentHTML('beforeend', `<div class="track-header-item"><span class="dot ${t.kind}"></span>${t.id}</div>`);
  });

  // Sincroniza scroll vertical entre headers e tracks
  $('timelineScroll').onscroll = () => {
    hdr.scrollTop = $('timelineScroll').scrollTop;
  };

  const ruler = $('timelineRuler');
  ruler.style.width = totalWidth + 'px';
  ruler.innerHTML = '';
  for (let s = 0; s <= state.lobbyConfig.timeline; s++) {
    const tick = document.createElement('div');
    tick.className = 'ruler-tick';
    tick.style.left = (s * state.pxPerSec) + 'px';
    tick.textContent = `0:${String(s).padStart(2, '0')}`;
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

// Scrub na régua com Pointer Events (funciona no touch)
let isScrubbing = false;
$('timelineRuler').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  isScrubbing = true;
  scrubToEvent(e);
});
window.addEventListener('pointermove', (e) => { if (isScrubbing) scrubToEvent(e); });
window.addEventListener('pointerup', () => { isScrubbing = false; });
window.addEventListener('pointercancel', () => { isScrubbing = false; });

function scrubToEvent(e) {
  const rect = $('timelineRuler').getBoundingClientRect();
  const x = Math.max(0, e.clientX - rect.left);
  state.currentTime = Math.min(state.lobbyConfig.timeline, x / state.pxPerSec);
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

// ---------- CLIPES ----------
function pushUndo() {
  state.undoStack.push(JSON.stringify(state.clips));
  if (state.undoStack.length > 25) state.undoStack.shift();
}

function createClipFromAsset(asset, trackId, startTime) {
  pushUndo();
  const clip = {
    id: 'clp_' + Math.random().toString(36).slice(2, 9),
    assetId: asset.id,
    trackId,
    startTime: Math.max(0, Math.min(state.lobbyConfig.timeline - 0.5, startTime)),
    duration: Math.min(asset.duration, state.lobbyConfig.timeline - startTime),
    sourceOffset: 0,
    updatedAt: Date.now(),
    editedBy: { name: userProfile.name, color: userProfile.color },
    props: {
      zoomX: 1, zoomY: 1, linkZoom: true, posX: 0, posY: 0, rotation: 0,
      flipH: false, flipV: false, cropL: 0, cropR: 0, cropT: 0, cropB: 0,
      speed: 100, volume: 100, freeze: false
    }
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
    const asset = state.assets.find(a => a.id === clip.assetId);
    if (!row || !asset) return;

    const el = document.createElement('div');
    el.className = `timeline-clip ${asset.type === 'audio' ? 'audio-clip' : 'video-clip'}`;
    if (clip.id === state.selectedClipId) el.classList.add('selected');
    if (state.tool === 'blade') el.classList.add('blade-hover');

    el.style.left = (clip.startTime * state.pxPerSec) + 'px';
    el.style.width = Math.max(24, clip.duration * state.pxPerSec) + 'px';
    if (clip.editedBy && clip.editedBy.name !== userProfile.name) el.style.borderColor = clip.editedBy.color;

    el.innerHTML = `
      <div class="clip-trim-handle left"></div>
      <span>${asset.name}</span>
      ${clip.editedBy ? `<span class="clip-peer-badge" style="background:${clip.editedBy.color}">${clip.editedBy.name.slice(0, 5)}</span>` : ''}
      <div class="clip-trim-handle right"></div>
    `;

    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();

      if (state.tool === 'blade') {
        const rect = el.getBoundingClientRect();
        const clickTime = clip.startTime + (e.clientX - rect.left) / state.pxPerSec;
        splitClipAt(clip, clickTime);
        return;
      }

      state.selectedClipId = clip.id;
      syncInspectorFromClip();
      renderTimelineClips();

      const isTrimL = e.target.classList.contains('left');
      const isTrimR = e.target.classList.contains('right');
      const startX = e.clientX;
      const origStart = clip.startTime;
      const origDur = clip.duration;
      const origOffset = clip.sourceOffset;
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
            const wantKind = asset.type === 'audio' ? 'audio' : 'video';
            if (targetRow.dataset.kind === wantKind) clip.trackId = targetRow.dataset.trackId;
          }
        }
        clip.updatedAt = Date.now();
        clip.editedBy = { name: userProfile.name, color: userProfile.color };
        renderTimelineClips();
        renderPreviewFrame();

        if (Date.now() - lastNetSend > 50) {
          lastNetSend = Date.now();
          broadcastMsg({ type: 'CLIP_UPSERT', clip });
        }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        state.editsCount++;
        broadcastMsg({ type: 'CLIP_UPSERT', clip });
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

  clip.duration = firstDur;
  clip.updatedAt = Date.now();
  clip.editedBy = { name: userProfile.name, color: userProfile.color };

  const rightClip = JSON.parse(JSON.stringify(clip));
  rightClip.id = 'clp_' + Math.random().toString(36).slice(2, 9);
  rightClip.startTime = splitTime;
  rightClip.duration = secondDur;
  rightClip.sourceOffset = clip.sourceOffset + firstDur * (clip.props.speed / 100);
  rightClip.updatedAt = Date.now();

  state.clips.push(rightClip);
  state.editsCount++;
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
$('toolBlade').addEventListener('click', () => {
  setTool('blade');
  showToast('Modo Corte ativado: toque onde deseja dividir o clipe');
});
$('btnSnap').addEventListener('click', () => {
  state.snap = !state.snap;
  $('btnSnap').classList.toggle('active', state.snap);
});

$('btnUndo').addEventListener('click', () => {
  if (!state.undoStack.length) return;
  state.clips = JSON.parse(state.undoStack.pop());
  renderTimelineClips();
  syncInspectorFromClip();
  renderPreviewFrame();
});

$('btnDeleteClip').addEventListener('click', deleteSelectedClip);
function deleteSelectedClip() {
  if (!state.selectedClipId) return;
  pushUndo();
  const id = state.selectedClipId;
  state.clips = state.clips.filter(c => c.id !== id);
  state.selectedClipId = null;
  broadcastMsg({ type: 'CLIP_DELETE', clipId: id });
  renderTimelineClips();
  syncInspectorFromClip();
  renderPreviewFrame();
}

window.addEventListener('keydown', (e) => {
  if (state.view !== 'editor') return;
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

  if (e.code === 'Space') { e.preventDefault(); togglePlayback(); }
  else if (e.key === 'a' || e.key === 'A') setTool('select');
  else if (e.key === 'b' || e.key === 'B') setTool('blade');
  else if (e.key === '/') { e.preventDefault(); $('editorChatInput').focus(); }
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
    pasted.id = 'clp_' + Math.random().toString(36).slice(2, 9);
    pasted.startTime = state.currentTime;
    pasted.updatedAt = Date.now();
    state.clips.push(pasted);
    state.selectedClipId = pasted.id;
    broadcastMsg({ type: 'CLIP_UPSERT', clip: pasted });
    renderTimelineClips();
    syncInspectorFromClip();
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

  const p = clip.props;
  $('inpZoomX').value = p.zoomX;
  $('inpZoomY').value = p.zoomY;
  $('btnLinkZoom').classList.toggle('active', p.linkZoom);
  $('inpPosX').value = p.posX;
  $('inpPosY').value = p.posY;
  $('rngRot').value = $('inpRot').value = p.rotation;
  $('btnFlipH').classList.toggle('active', p.flipH);
  $('btnFlipV').classList.toggle('active', p.flipV);
  $('rngCropL').value = $('inpCropL').value = p.cropL;
  $('rngCropR').value = $('inpCropR').value = p.cropR;
  $('rngCropT').value = $('inpCropT').value = p.cropT;
  $('rngCropB').value = $('inpCropB').value = p.cropB;
  $('rngSpeed').value = $('inpSpeed').value = p.speed;
  $('rngVol').value = $('inpVol').value = p.volume;
  $('chkFreeze').checked = p.freeze;

  const asset = state.assets.find(a => a.id === clip.assetId);
  $('clipInfoBox').innerHTML = `
    <div class="stat-line"><span>Arquivo</span><strong>${asset?.name || '-'}</strong></div>
    <div class="stat-line"><span>Track</span><strong>${clip.trackId}</strong></div>
    <div class="stat-line"><span>Início</span><strong>${clip.startTime.toFixed(2)}s</strong></div>
    <div class="stat-line"><span>Duração</span><strong>${clip.duration.toFixed(2)}s</strong></div>
    <div class="stat-line"><span>Editado por</span><strong>${clip.editedBy?.name || '-'}</strong></div>
  `;
}

function updateSelectedProp(fn) {
  const clip = state.clips.find(c => c.id === state.selectedClipId);
  if (!clip) return;
  fn(clip.props);
  clip.updatedAt = Date.now();
  clip.editedBy = { name: userProfile.name, color: userProfile.color };
  state.editsCount++;
  broadcastMsg({ type: 'CLIP_UPSERT', clip });
  renderPreviewFrame();
}

$('btnLinkZoom').addEventListener('click', () => { updateSelectedProp(p => p.linkZoom = !p.linkZoom); syncInspectorFromClip(); });
$('inpZoomX').addEventListener('input', (e) => updateSelectedProp(p => {
  p.zoomX = Number(e.target.value) || 0.1;
  if (p.linkZoom) { p.zoomY = p.zoomX; $('inpZoomY').value = p.zoomY; }
}));
$('inpZoomY').addEventListener('input', (e) => updateSelectedProp(p => {
  p.zoomY = Number(e.target.value) || 0.1;
  if (p.linkZoom) { p.zoomX = p.zoomY; $('inpZoomX').value = p.zoomX; }
}));
$('inpPosX').addEventListener('input', (e) => updateSelectedProp(p => p.posX = Number(e.target.value) || 0));
$('inpPosY').addEventListener('input', (e) => updateSelectedProp(p => p.posY = Number(e.target.value) || 0));

const bindDual = (rngId, inpId, key) => {
  $(rngId).addEventListener('input', (e) => { $(inpId).value = e.target.value; updateSelectedProp(p => p[key] = Number(e.target.value)); });
  $(inpId).addEventListener('input', (e) => { $(rngId).value = e.target.value; updateSelectedProp(p => p[key] = Number(e.target.value)); });
};
bindDual('rngRot', 'inpRot', 'rotation');
bindDual('rngCropL', 'inpCropL', 'cropL');
bindDual('rngCropR', 'inpCropR', 'cropR');
bindDual('rngCropT', 'inpCropT', 'cropT');
bindDual('rngCropB', 'inpCropB', 'cropB');
bindDual('rngSpeed', 'inpSpeed', 'speed');
bindDual('rngVol', 'inpVol', 'volume');

$('btnFlipH').addEventListener('click', () => { updateSelectedProp(p => p.flipH = !p.flipH); syncInspectorFromClip(); });
$('btnFlipV').addEventListener('click', () => { updateSelectedProp(p => p.flipV = !p.flipV); syncInspectorFromClip(); });
$('chkFreeze').addEventListener('change', (e) => updateSelectedProp(p => p.freeze = e.target.checked));

$('btnResetTransform').addEventListener('click', () => {
  updateSelectedProp(p => { p.zoomX = 1; p.zoomY = 1; p.posX = 0; p.posY = 0; p.rotation = 0; p.flipH = false; p.flipV = false; });
  syncInspectorFromClip();
});
$('btnResetCrop').addEventListener('click', () => {
  updateSelectedProp(p => { p.cropL = 0; p.cropR = 0; p.cropT = 0; p.cropB = 0; });
  syncInspectorFromClip();
});
$('btnResetSpeed').addEventListener('click', () => {
  updateSelectedProp(p => { p.speed = 100; p.volume = 100; p.freeze = false; });
  syncInspectorFromClip();
});

// ---------- ENGINE DE PLAYBACK (CANVAS + WEB AUDIO + iOS SAFE) ----------
function getOrCreateMediaEl(clip, asset) {
  let entry = mediaCache.get(clip.id);
  if (entry) return entry;

  if (asset.type === 'image') {
    const img = new Image();
    img.src = asset.url;
    entry = { el: img, type: 'image' };
  } else {
    const el = document.createElement(asset.type);
    el.src = asset.url;
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.playsInline = true; // Crítico para iPhone/Safari
    el.setAttribute('playsinline', '');
    ensureAudioCtx();
    const src = audioCtx.createMediaElementSource(el);
    const gain = audioCtx.createGain();
    src.connect(gain);
    gain.connect(masterGain);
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
  } else {
    cancelAnimationFrame(rafId);
    pauseAllMedia();
  }
}

function pauseAllMedia() {
  mediaCache.forEach(entry => {
    if (entry.type !== 'image' && !entry.el.paused) entry.el.pause();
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
    pauseAllMedia();
    updatePlayheadUI();
    renderPreviewFrame();
    return;
  }

  updatePlayheadUI();
  renderPreviewFrame();
  rafId = requestAnimationFrame(rafLoop);
}

function renderPreviewFrame() {
  const canvas = $('previewCanvas');
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  const activeClips = state.clips.filter(c => state.currentTime >= c.startTime && state.currentTime < c.startTime + c.duration);

  mediaCache.forEach((entry, cid) => {
    if (entry.type !== 'image' && !activeClips.some(c => c.id === cid)) {
      if (!entry.el.paused) entry.el.pause();
    }
  });

  const videoClips = activeClips
    .filter(c => c.trackId.startsWith('V'))
    .sort((a, b) => Number(a.trackId.slice(1)) - Number(b.trackId.slice(1)));
  const audioClips = activeClips.filter(c => c.trackId.startsWith('A'));

  [...videoClips, ...audioClips].forEach(clip => {
    const asset = state.assets.find(a => a.id === clip.assetId);
    if (!asset || asset.type === 'image') return;
    const entry = getOrCreateMediaEl(clip, asset);
    const speed = clip.props.freeze ? 0.0001 : (clip.props.speed / 100);
    const targetMediaTime = clip.props.freeze
      ? clip.sourceOffset
      : clip.sourceOffset + (state.currentTime - clip.startTime) * speed;

    entry.el.playbackRate = Math.min(4, Math.max(0.25, speed));
    const maxVolFactor = state.lobbyConfig.maxVol / 100;
    if (entry.gain) entry.gain.gain.value = (clip.props.volume / 100) * maxVolFactor;

    if (Math.abs(entry.el.currentTime - targetMediaTime) > 0.25) {
      try { entry.el.currentTime = Math.min(entry.el.duration || 999, Math.max(0, targetMediaTime)); } catch {}
    }
    if (state.isPlaying && !clip.props.freeze && entry.el.paused) {
      entry.el.play().catch(() => {});
    }
  });

  videoClips.forEach(clip => {
    const asset = state.assets.find(a => a.id === clip.assetId);
    if (!asset) return;
    const entry = getOrCreateMediaEl(clip, asset);
    const el = entry.el;
    const mediaW = el.videoWidth || el.naturalWidth;
    const mediaH = el.videoHeight || el.naturalHeight;
    if (!mediaW || !mediaH) return;

    const scale = Math.min(W / mediaW, H / mediaH);
    const drawW = mediaW * scale;
    const drawH = mediaH * scale;
    const p = clip.props;

    ctx.save();
    ctx.translate(W / 2 + p.posX, H / 2 + p.posY);
    ctx.rotate((p.rotation * Math.PI) / 180);
    ctx.scale(p.flipH ? -p.zoomX : p.zoomX, p.flipV ? -p.zoomY : p.zoomY);

    const cl = (p.cropL / 100) * drawW;
    const cr = (p.cropR / 100) * drawW;
    const ct = (p.cropT / 100) * drawH;
    const cb = (p.cropB / 100) * drawH;
    ctx.beginPath();
    ctx.rect(-drawW / 2 + cl, -drawH / 2 + ct, Math.max(1, drawW - cl - cr), Math.max(1, drawH - ct - cb));
    ctx.clip();

    ctx.drawImage(el, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  });
}

// ---------- RENDERIZAÇÃO FINAL (ANDROID + IPHONE + PC) ----------
$('btnFinishRender').addEventListener('click', () => {
  broadcastMsg({ type: 'FINISH_RENDER' });
  startBrowserRender();
});

async function startBrowserRender() {
  state.isPlaying = false;
  pauseAllMedia();
  clearInterval(matchTimerInterval);
  switchView('results');

  $('resTitle').textContent = state.lobbyConfig.name;
  $('statPlayers').textContent = state.players.length;
  $('statTimeline').textContent = `${state.lobbyConfig.timeline}s`;
  $('statEdits').textContent = state.editsCount;
  $('resPlayersList').innerHTML = state.players.map(p => `<div class="player-tile"><span class="user-avatar" style="background:${p.color}">${p.name[0]}</span>${p.name}</div>`).join('');

  $('renderProgressBox').classList.remove('hidden');
  $('resultVideoPlayer').classList.add('hidden');
  $('btnDownloadResult').classList.add('hidden');

  ensureAudioCtx();
  const canvas = $('previewCanvas');
  const videoStream = canvas.captureStream(30);
  const combined = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...renderDest.stream.getAudioTracks()
  ]);

  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
  const mimeType = candidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
  const recorder = mimeType ? new MediaRecorder(combined, { mimeType }) : new MediaRecorder(combined);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };

  recorder.onstop = () => {
    const finalType = mimeType || 'video/webm';
    const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: finalType });
    const url = URL.createObjectURL(blob);
    $('renderProgressBox').classList.add('hidden');
    $('resultVideoPlayer').src = url;
    $('resultVideoPlayer').classList.remove('hidden');
    $('btnDownloadResult').href = url;
    $('btnDownloadResult').download = `editmash-render.${ext}`;
    $('btnDownloadResult').classList.remove('hidden');

    state.library.unshift({
      id: 'lib_' + Date.now(),
      title: state.lobbyConfig.name,
      url,
      likes: 1,
      players: state.players.length,
      edits: state.editsCount
    });
  };

  state.currentTime = 0;
  state.isPlaying = true;
  recorder.start(200);
  const startWall = performance.now();
  const totalSec = state.lobbyConfig.timeline;

  function renderStep(now) {
    const elapsed = (now - startWall) / 1000;
    state.currentTime = Math.min(totalSec, elapsed);
    const pct = Math.min(100, Math.round((elapsed / totalSec) * 100));
    $('renderStatusText').textContent = `Renderizando vídeo no navegador... ${pct}%`;
    $('renderProgressFill').style.width = `${pct}%`;

    renderPreviewFrame();

    if (elapsed < totalSec) {
      requestAnimationFrame(renderStep);
    } else {
      state.isPlaying = false;
      pauseAllMedia();
      recorder.stop();
    }
  }
  requestAnimationFrame(renderStep);
}

$('btnBackToHomeFromResults').addEventListener('click', () => {
  cleanupNetwork();
  switchView('home');
});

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
    grid.innerHTML = '<div class="empty-state">Nenhum vídeo renderizado nesta sessão ainda. Entre em um lobby e renderize sua primeira edição!</div>';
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
        <div>
          <strong>${item.title}</strong>
          <div class="subtext">👥 ${item.players} • ✂ ${item.edits} edits</div>
        </div>
        <button class="pill">♥ ${item.likes}</button>
      </div>
    `;
    card.querySelector('button').addEventListener('click', (e) => {
      item.likes++;
      e.target.textContent = `♥ ${item.likes}`;
    });
    grid.appendChild(card);
  });
}
