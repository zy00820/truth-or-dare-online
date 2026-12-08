/* ============================================
   真心话大冒险 - 主应用逻辑
   联机版（Supabase Realtime）
   ============================================ */

// ---------- 全局状态 ----------
const state = {
  myId: null,           // 我的 players.id（DB uuid）
  myNickname: null,
  myColor: null,
  roomCode: null,
  roomId: null,
  isHost: false,
  playerOrder: null,    // 当前玩家顺序（player_order uuid[]）
  players: [],          // [{ id, nickname, color, isHost, online }]
  game: {
    status: 'waiting',
    phase: 'choose_type',
    roundNumber: 1,
    currentPlayerIndex: 0,
    questionType: null,
    questionContent: null,
  },
  channel: null,
  roomsSub: null,
  playersSub: null,
};

// ---------- 常量 ----------
const COLORS = [
  '#ff6b9d', '#ffd43b', '#51cf66', '#4dabf7',
  '#c44dff', '#ff922b', '#20c997', '#f06595',
];

// ---------- 通用 ----------
function showPage(id) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function showToast(msg, type = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show ' + (type || '');
  clearTimeout(showToast._tid);
  showToast._tid = setTimeout(() => t.classList.remove('show'), 2500);
}

function generateRoomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function pickColor() {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function isCurrentPlayer() {
  const cur = state.players[state.game.currentPlayerIndex];
  return cur && cur.id === state.myId;
}

// 把 players 按 playerOrder 重排（如果有）
function reorderPlayers() {
  if (!state.playerOrder || !Array.isArray(state.playerOrder) || state.playerOrder.length === 0) {
    // 没顺序就按加入时间
    state.players.sort((a, b) => a.joined_at_ts - b.joined_at_ts);
    return;
  }
  // 按 player_order 排
  const order = state.playerOrder;
  state.players.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    if (ia === -1 && ib === -1) return 0;
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

// ---------- 初始化 ----------
function init() {
  state.myColor = pickColor();
  bindHallEvents();
  bindRoomEvents();
  bindGameEvents();
}

/* ============================================
   大厅（创建 / 加入房间）
   ============================================ */
function bindHallEvents() {
  document.getElementById('btnCreateRoom').addEventListener('click', createRoom);
  document.getElementById('btnJoinRoom').addEventListener('click', joinRoom);

  document.getElementById('hostName').addEventListener('keydown', e => {
    if (e.key === 'Enter') createRoom();
  });
  document.getElementById('joinCode').addEventListener('keydown', e => {
    if (e.key === 'Enter') joinRoom();
  });
}

async function createRoom() {
  const nickname = document.getElementById('hostName').value.trim();
  if (!nickname) return showToast('请输入昵称', 'error');

  state.myNickname = nickname;
  state.isHost = true;

  // 生成唯一房间码
  let roomCode;
  while (true) {
    roomCode = generateRoomCode();
    const { data, error } = await supabase
      .from('rooms')
      .select('id')
      .eq('room_code', roomCode);
    if (error) { showToast('网络错误', 'error'); return; }
    if (!data || data.length === 0) break;
  }

  // 插入房间
  const { data: rooms, error: err } = await supabase
    .from('rooms')
    .insert({
      room_code: roomCode,
      host_nickname: nickname,
      status: 'waiting',
      current_player_index: 0,
      round_number: 1,
      phase: 'choose_type',
      question_type: null,
      question_content: null,
      player_order: [],
    })
    .select();

  if (err) { showToast('创建房间失败', 'error'); return; }

  state.roomCode = roomCode;
  state.roomId = rooms[0].id;

  // 插入自己到 players
  const { data: me, error: perr } = await supabase
    .from('players')
    .insert({
      room_id: state.roomId,
      nickname,
      color: state.myColor,
    })
    .select();

  if (perr) { showToast('加入失败', 'error'); return; }

  state.myId = me[0].id;
  state.players = [{
    id: me[0].id,
    nickname,
    color: state.myColor,
    isHost: true,
    online: true,
    joined_at_ts: Date.now(),
  }];

  await setupRealtime();
  enterRoomView();
  showToast('房间创建成功！', 'success');
}

async function joinRoom() {
  const nickname = document.getElementById('joinName').value.trim();
  const code = document.getElementById('joinCode').value.trim();

  if (!nickname) return showToast('请输入昵称', 'error');
  if (!code || code.length !== 6) return showToast('请输入 6 位房间码', 'error');

  state.myNickname = nickname;
  state.isHost = false;

  // 查房间
  const { data: rooms, error } = await supabase
    .from('rooms')
    .select()
    .eq('room_code', code);

  if (error) { showToast('网络错误', 'error'); return; }
  if (!rooms || rooms.length === 0) return showToast('房间不存在', 'error');
  if (rooms[0].status === 'ended') return showToast('游戏已结束', 'error');

  const room = rooms[0];
  state.roomCode = code;
  state.roomId = room.id;

  // 插入自己到 players
  const { data: me, error: perr } = await supabase
    .from('players')
    .insert({
      room_id: state.roomId,
      nickname,
      color: state.myColor,
    })
    .select();

  if (perr) { showToast('加入失败', 'error'); return; }
  state.myId = me[0].id;

  // 加载已有玩家
  await loadPlayers();

  // 启动 Realtime
  await setupRealtime();

  if (room.status === 'playing') {
    syncGameFromDb(room);
    enterGameView();
  } else {
    enterRoomView();
  }

  showToast('加入成功！', 'success');
}

/* ============================================
   Realtime 订阅
   ============================================ */
async function setupRealtime() {
  // 1. Presence + Broadcast
  const channel = supabase.channel(`room-${state.roomCode}`, {
    config: { presence: { key: state.roomCode } },
  });

  channel
    .on('presence', { event: 'sync' }, () => loadPlayers())
    .on('presence', { event: 'join' }, () => loadPlayers())
    .on('presence', { event: 'leave' }, () => loadPlayers())
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({
          id: state.myId,
          nickname: state.myNickname,
          color: state.myColor,
        });
      }
    });

  state.channel = channel;

  // 2. rooms 表变化
  state.roomsSub = supabase
    .channel(`rooms-${state.roomCode}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'rooms', filter: `id=eq.${state.roomId}` },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          showToast('房间已删除', 'error');
          cleanup();
          showPage('hall');
          return;
        }
        syncGameFromDb(payload.new);

        // 页面跳转
        if (payload.new.status === 'playing') {
          enterGameView();
        } else if (payload.new.status === 'waiting') {
          enterRoomView();
        } else if (payload.new.status === 'ended') {
          showToast('游戏结束', 'success');
          cleanup();
          showPage('hall');
        } else {
          // playing 状态下 phase 变化 → 直接刷新视角
          enterGameView();
        }
      }
    )
    .subscribe();

  // 3. players 表变化
  state.playersSub = supabase
    .channel(`players-${state.roomCode}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'players', filter: `room_id=eq.${state.roomId}` },
      () => loadPlayers()
    )
    .subscribe();
}

async function cleanup() {
  // Presence 里移除自己
  if (state.channel) {
    try {
      await state.channel.track({ id: state.myId, nickname: state.myNickname, color: state.myColor, leave: true });
    } catch (e) {}
    await state.channel.unsubscribe();
    state.channel = null;
  }
  if (state.roomsSub) {
    await state.roomsSub.unsubscribe();
    state.roomsSub = null;
  }
  if (state.playersSub) {
    await state.playersSub.unsubscribe();
    state.playersSub = null;
  }
}

/* ============================================
   数据加载 & 同步
   ============================================ */
async function loadPlayers() {
  const { data, error } = await supabase
    .from('players')
    .select('*')
    .eq('room_id', state.roomId);

  if (error) return;

  // Presence 在线状态
  const presState = state.channel ? state.channel.presenceState() : {};
  const onlineSet = new Set(
    Object.values(presState).flat().map(p => p.id)
  );

  state.players = data.map(p => ({
    id: p.id,
    nickname: p.nickname,
    color: p.color || pickColor(),
    isHost: false,
    online: onlineSet.has(p.id),
    joined_at_ts: new Date(p.joined_at).getTime(),
  }));

  // 标记房主
  const { data: room } = await supabase
    .from('rooms')
    .select('host_nickname, player_order')
    .eq('id', state.roomId)
    .maybeSingle();

  if (room) {
    state.players.forEach(p => {
      if (p.nickname === room.host_nickname) p.isHost = true;
    });
    state.playerOrder = room.player_order || [];
  }

  reorderPlayers();
  renderPlayers();
}

function syncGameFromDb(row) {
  if (!row) return;
  state.game.status = row.status;
  state.game.phase = row.phase;
  state.game.roundNumber = row.round_number;
  state.game.currentPlayerIndex = row.current_player_index;
  state.game.questionType = row.question_type;
  state.game.questionContent = row.question_content;

  // 同步 player_order 并重排玩家
  if (row.player_order && Array.isArray(row.player_order)) {
    state.playerOrder = row.player_order;
    reorderPlayers();
  }
}

/* ============================================
   房间等待页
   ============================================ */
function enterRoomView() {
  showPage('room');
  document.getElementById('roomCode').textContent = state.roomCode;
  renderPlayers();
}

function renderPlayers() {
  // 房间等待页玩家列表
  const roomList = document.getElementById('playersList');
  if (roomList) {
    roomList.innerHTML = state.players.map(p => `
      <div class="player-item">
        <div class="player-avatar" style="background:${p.color}">
          ${p.nickname[0]}
        </div>
        <span class="player-name">${p.nickname}</span>
        ${p.isHost ? '<span class="player-host-badge">👑 房主</span>' : ''}
      </div>
    `).join('');

    document.getElementById('playerCount').textContent = `(${state.players.length})`;

    const hint = document.getElementById('waitingHint');
    const start = document.getElementById('btnStartGame');

    if (state.isHost && state.players.length >= 2) {
      hint.style.display = 'none';
      start.style.display = 'block';
    } else if (state.isHost) {
      hint.innerHTML = `等待更多玩家加入... <span class="sub">至少 2 人才能开始游戏</span>`;
      hint.style.display = 'block';
      start.style.display = 'none';
    } else {
      hint.innerHTML = `房间码：<strong>${state.roomCode}</strong><br />
        等待房主开始游戏... <span class="sub">${state.players.length} 人已加入</span>`;
      hint.style.display = 'block';
      start.style.display = 'none';
    }
  }

  // 游戏页迷你列表
  const miniList = document.getElementById('miniPlayers');
  if (miniList) {
    miniList.innerHTML = state.players.map((p, i) => `
      <div class="mini-player ${i === state.game.currentPlayerIndex ? 'current' : ''}">
        <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color}"></span>
        ${p.nickname}${p.isHost ? ' 👑' : ''}
      </div>
    `).join('');
  }
}

/* ============================================
   房间事件
   ============================================ */
function bindRoomEvents() {
  document.getElementById('btnLeaveRoom').addEventListener('click', leaveRoom);
  document.getElementById('btnCopyCode').addEventListener('click', () => {
    navigator.clipboard.writeText(state.roomCode).then(() => {
      showToast('房间码已复制', 'success');
    });
  });
  document.getElementById('btnStartGame').addEventListener('click', startGame);
}

async function leaveRoom() {
  // 先删玩家记录，再清理
  if (state.myId) {
    await supabase.from('players').delete().eq('id', state.myId);
  }

  // 如果自己是房主，把房间 status 置为 ended
  if (state.isHost) {
    await supabase.from('rooms').update({ status: 'ended' }).eq('id', state.roomId);
  }

  await cleanup();
  resetState();
  showPage('hall');
  showToast('已退出房间', 'success');
}

function resetState() {
  state.roomCode = null;
  state.roomId = null;
  state.playerOrder = null;
  state.players = [];
  state.game = {
    status: 'waiting', phase: 'choose_type', roundNumber: 1,
    currentPlayerIndex: 0, questionType: null, questionContent: null,
  };
}

/* ============================================
   开始游戏（房主操作）
   ============================================ */
async function startGame() {
  if (!state.isHost) return;
  if (state.players.length < 2) return showToast('至少需要 2 人', 'error');

  // 打乱玩家顺序，按打乱后的 id 存入 player_order
  const shuffled = shuffle([...state.players]);
  const orderIds = shuffled.map(p => p.id);
  state.playerOrder = orderIds;
  state.players = shuffled;

  const { error } = await supabase
    .from('rooms')
    .update({
      status: 'playing',
      current_player_index: 0,
      round_number: 1,
      phase: 'choose_type',
      question_type: null,
      question_content: null,
      player_order: orderIds,
    })
    .eq('id', state.roomId);

  if (error) { showToast('开始失败', 'error'); return; }

  showToast('游戏开始！', 'success');
  enterGameView();
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/* ============================================
   游戏视图 & 渲染
   ============================================ */
function enterGameView() {
  showPage('game');
  renderPlayers();

  document.getElementById('roundNumber').textContent = state.game.roundNumber;

  const cur = state.players[state.game.currentPlayerIndex];
  const curName = cur ? cur.nickname : '-';
  document.getElementById('currentPlayerInfo').textContent = `🎯 轮到：${curName}`;

  // 隐藏所有 phase
  ['phaseChoose', 'phaseQuestion', 'phaseSpectate'].forEach(id => {
    document.getElementById(id).style.display = 'none';
  });
  document.getElementById('questionActions').style.display = 'none';
  document.getElementById('btnNextRound').style.display = 'none';

  if (isCurrentPlayer()) {
    // 我是当前出题人
    if (state.game.phase === 'choose_type') showMeChoosePhase();
    else if (state.game.phase === 'question') showMeQuestionPhase();
    else if (state.game.phase === 'done') showMeNextPhase();
  } else {
    showSpectateView();
  }
}

function showMeChoosePhase() {
  document.getElementById('phaseChoose').style.display = 'flex';
  document.getElementById('chooseHint').textContent = '轮到你了，选一个吧！';
}

function showMeQuestionPhase() {
  document.getElementById('phaseQuestion').style.display = 'flex';
  const t = state.game.questionType;
  document.getElementById('questionType').textContent = t === 'truth' ? '💬 真心话' : '🔥 大冒险';
  document.getElementById('questionType').className = 'question-type ' + t;
  document.getElementById('questionContent').textContent = state.game.questionContent;
  document.getElementById('questionActions').style.display = 'flex';
}

function showMeNextPhase() {
  document.getElementById('phaseQuestion').style.display = 'flex';
  const t = state.game.questionType;
  document.getElementById('questionType').textContent = t === 'truth' ? '💬 真心话' : '🔥 大冒险';
  document.getElementById('questionType').className = 'question-type ' + t;
  document.getElementById('questionContent').textContent = state.game.questionContent;
  document.getElementById('btnNextRound').style.display = 'block';
}

function showSpectateView() {
  document.getElementById('phaseSpectate').style.display = 'flex';
  const cur = state.players[state.game.currentPlayerIndex];
  const curName = cur ? cur.nickname : '—';
  const box = document.getElementById('spectateInfo');

  if (state.game.phase === 'choose_type') {
    box.innerHTML = `<strong>${curName}</strong> 正在选择真心话还是大冒险...<br />
      <span style="color:#666;font-size:0.9em;">稍等片刻~</span>`;
  } else {
    const t = state.game.questionType;
    const emoji = t === 'truth' ? '💬' : '🔥';
    const typeText = t === 'truth' ? '真心话' : '大冒险';
    box.innerHTML = `
      <div style="margin-bottom:12px;">${emoji} ${typeText}</div>
      <div style="font-size:1.2em;">${state.game.questionContent}</div>
      <div style="color:#888;margin-top:16px;font-size:0.9em;">— ${curName} 来挑战吧！</div>
    `;
  }
}

/* ============================================
   游戏事件
   ============================================ */
function bindGameEvents() {
  document.getElementById('btnBackHall').addEventListener('click', leaveRoom);

  document.querySelectorAll('.btn-choice').forEach(btn => {
    btn.addEventListener('click', () => onChooseType(btn.dataset.type));
  });

  document.getElementById('btnSkip').addEventListener('click', () => onAction('skip'));
  document.getElementById('btnDone').addEventListener('click', () => onAction('done'));
  document.getElementById('btnNextRound').addEventListener('click', nextRound);
}

// 选真心话 / 大冒险
async function onChooseType(type) {
  if (!isCurrentPlayer()) return;

  // 抽题
  const { data, error } = await supabase
    .from('questions')
    .select('content')
    .eq('type', type)
    .order('random()')
    .limit(1);

  if (error || !data || data.length === 0) {
    showToast('题库加载失败', 'error');
    return;
  }

  const content = data[0].content;

  const { error: uerr } = await supabase
    .from('rooms')
    .update({
      phase: 'question',
      question_type: type,
      question_content: content,
    })
    .eq('id', state.roomId);

  if (uerr) { showToast('更新失败', 'error'); return; }

  // 本地先更新（减少等待）
  state.game.phase = 'question';
  state.game.questionType = type;
  state.game.questionContent = content;
  enterGameView();
}

// 完成 / 跳过
async function onAction(result) {
  if (!isCurrentPlayer()) return;

  // 记日志
  await supabase.from('game_log').insert({
    room_id: state.roomId,
    player_nickname: state.myNickname,
    action: result === 'done' ? '✅ 完成' : '⏭️ 跳过',
    detail: state.game.questionContent,
  });

  const { error } = await supabase
    .from('rooms')
    .update({ phase: 'done' })
    .eq('id', state.roomId);

  if (error) { showToast('更新失败', 'error'); return; }

  state.game.phase = 'done';
  enterGameView();
}

// 下一轮（出题人 & 房主都能推进）
async function nextRound() {
  if (!isCurrentPlayer() && !state.isHost) return;

  const nextIndex = (state.game.currentPlayerIndex + 1) % state.players.length;
  const isLoop = nextIndex === 0;

  // 循环回到第一个人时，检查是否有掉线的，剔除并更新 player_order
  let newOrder = state.playerOrder;
  if (isLoop) {
    const onlinePlayers = state.players.filter(p => p.online || p.id === state.myId);
    if (onlinePlayers.length < state.players.length) {
      newOrder = onlinePlayers.map(p => p.id);
      state.playerOrder = newOrder;
      state.players = onlinePlayers;
    }
  }

  const { error } = await supabase
    .from('rooms')
    .update({
      current_player_index: nextIndex,
      round_number: isLoop ? state.game.roundNumber + 1 : state.game.roundNumber,
      phase: 'choose_type',
      question_type: null,
      question_content: null,
      player_order: newOrder,
    })
    .eq('id', state.roomId);

  if (error) { showToast('更新失败', 'error'); return; }

  showToast(
    (isLoop ? `第 ${state.game.roundNumber + 1} 轮！` : '继续！'),
    'success'
  );
}

// ---------- 启动 ----------
init();
