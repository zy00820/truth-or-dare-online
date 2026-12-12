/* ============================================
   真心话大冒险联机版 · 主逻辑
   一键匹配 + 手动房间
   ============================================ */

// 防重复执行（浏览器框架/插件可能让脚本跑两次）
if (window.__APP_LOADED__) {
  console.warn('[app] 检测到重复加载，跳过');
} else {
  window.__APP_LOADED__ = true;

// ---------- 前置检查 ----------
if (!window.SUPABASE_READY) {
  // 未配置 Supabase，显示配置提示而不是让按钮崩掉
  document.addEventListener('DOMContentLoaded', () => {
    const hall = document.getElementById('hall');
    if (hall) {
      hall.innerHTML = `
        <div class="hall-wrap" style="text-align:center;padding-top:60px;">
          <div style="font-size:3em;margin-bottom:12px;">🔧</div>
          <h2 style="color:#fff;">还差一步配置</h2>
          <p style="color:#aaa;line-height:1.8;">
            请打开 <code style="background:#222;padding:2px 6px;border-radius:4px;">supabase-config.js</code><br/>
            把 <code>SUPABASE_URL</code> 和 <code>SUPABASE_ANON_KEY</code><br/>
            换成你自己的 Supabase 项目信息
          </p>
          <p style="color:#666;font-size:0.85em;margin-top:24px;">
            Supabase Dashboard → Project Settings → API
          </p>
        </div>
      `;
    }
  });
}

// ---------- 安全包装：全局直接用 window.supabase ----------
// （不在此声明 const，避免浏览器重复加载导致 SyntaxError）

// 所有需要 Supabase 的函数调用前先检查
function ensureSupabase() {
  if (!window.SUPABASE_READY) {
    showToast('请先配置 Supabase（supabase-config.js）', 'error');
    return false;
  }
  return true;
}

// ---------- 状态 ----------
const state = {
  myId: null,          // 我的 players.id (DB uuid)
  myNickname: null,
  myColor: null,
  roomCode: null,
  roomId: null,
  isHost: false,
  isMatchMode: false,  // true = 自动匹配房间
  playerOrder: null,
  players: [],
  game: {
    status: 'waiting', phase: 'choose_type', roundNumber: 1,
    currentPlayerIndex: 0, questionType: null, questionContent: null,
  },
  channel: null,
  roomsSub: null,
  playersSub: null,
  matchPollTimer: null,
};

// ---------- 常量 ----------
const COLORS = [
  '#ff6b9d', '#ffd43b', '#51cf66', '#4dabf7',
  '#c44dff', '#ff922b', '#20c997', '#f06595',
];

const ADJ_1 = ['快乐的', '酷炫的', '神秘的', '可爱的', '勇敢的', '机智的', '呆萌的', '帅气的', '优雅的', '搞怪的'];
const NOUNS_1 = ['小萌新', '大侠', '刺客', '法师', '猎人', '舞者', '诗人', '画家', '厨师', '王者', '萌新', '高手', '路人', '玩家'];

// ---------- 工具 ----------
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

function randomNickname() {
  return ADJ_1[Math.floor(Math.random() * ADJ_1.length)] + NOUNS_1[Math.floor(Math.random() * NOUNS_1.length)] + Math.floor(Math.random() * 99);
}

function isCurrentPlayer() {
  const cur = state.players[state.game.currentPlayerIndex];
  return cur && cur.id === state.myId;
}

function reorderPlayers() {
  if (!state.playerOrder || !Array.isArray(state.playerOrder) || state.playerOrder.length === 0) {
    state.players.sort((a, b) => a.joined_at_ts - b.joined_at_ts);
    return;
  }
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
  bindMatchingEvents();
  bindRoomEvents();
  bindGameEvents();
}

/* ============================================
   大厅事件
   ============================================ */
function bindHallEvents() {
  // 开始游戏（一键匹配）
  document.getElementById('btnQuickMatch').addEventListener('click', quickMatch);

  // 回车快速开始
  document.getElementById('nickname').addEventListener('keydown', e => {
    if (e.key === 'Enter') quickMatch();
  });

  // 高级选项折叠
  document.getElementById('advancedToggle').addEventListener('click', () => {
    const panel = document.getElementById('advancedPanel');
    const arrow = document.querySelector('#advancedToggle .arrow');
    panel.classList.toggle('open');
    arrow.textContent = panel.classList.contains('open') ? '▲' : '▼';
  });

  // 手动创建
  document.getElementById('btnCreateRoom').addEventListener('click', createManualRoom);
  document.getElementById('hostName').addEventListener('keydown', e => {
    if (e.key === 'Enter') createManualRoom();
  });

  // 手动加入
  document.getElementById('btnJoinRoom').addEventListener('click', joinManualRoom);
  document.getElementById('joinCode').addEventListener('keydown', e => {
    if (e.key === 'Enter') joinManualRoom();
  });
}

/* ============================================
   一键匹配核心逻辑
   ============================================ */
async function quickMatch() {
  if (!ensureSupabase()) return;
  // 取昵称
  const input = document.getElementById('nickname').value.trim();
  state.myNickname = input || randomNickname();
  state.isMatchMode = true;

  enterMatchingView();
  updateMatchingStatus('正在寻找对手...');

  // 先试加入一个正在等人的匹配房间
  const joined = await tryJoinMatchRoom();
  if (joined) return;

  // 没有空闲房间 → 自己创建一个匹配房间等别人
  const created = await createMatchRoom();
  if (created) {
    // 进入匹配等待：持续轮询 + Realtime 监听
    waitForMatch();
  } else {
    showToast('匹配失败，请重试', 'error');
    showPage('hall');
  }
}

async function tryJoinMatchRoom() {
  // 找 match_mode='match' + status='waiting' + 人数 < max_players 的房间
  const { data: rooms, error } = await supabase
    .from('rooms')
    .select(`*, players!inner (id)`)
    .eq('match_mode', 'match')
    .eq('status', 'waiting')
    .order('created_at', { ascending: true })
    .limit(20);

  if (error) return false;

  // 用 room_player_counts view 查人数（更准确）
  const { data: counts } = await supabase
    .from('room_player_counts')
    .select('*')
    .eq('match_mode', 'match')
    .eq('status', 'waiting')
    .order('created_at', { ascending: true })
    .limit(20);

  if (!counts || counts.length === 0) return false;

  // 挑一个未满的（优先最早创建的，保证公平）
  for (const rc of counts) {
    if (rc.player_count < rc.max_players) {
      // 检查房间是否还在
      const { data: room } = await supabase
        .from('rooms')
        .select()
        .eq('id', rc.room_id)
        .eq('status', 'waiting')
        .maybeSingle();

      if (!room) continue;

      // 加入
      const { data: me, error: perr } = await supabase
        .from('players')
        .insert({
          room_id: room.id,
          nickname: state.myNickname,
          color: state.myColor,
        })
        .select();

      if (perr) continue; // 被别人抢先了，试下一个

      state.myId = me[0].id;
      state.roomId = room.id;
      state.roomCode = room.room_code;
      state.isHost = (room.host_nickname === state.myNickname);

      await setupRealtime();
      await loadPlayers();

      // 检查凑齐没
      const { data: finalCount } = await supabase
        .from('room_player_counts')
        .select('*')
        .eq('room_id', room.id)
        .maybeSingle();

      if (finalCount && finalCount.player_count >= room.min_players) {
        // 人齐了 → 自动开始
        await autoStartGame();
      } else {
        enterRoomView();
      }
      return true;
    }
  }
  return false;
}

async function createMatchRoom() {
  // 生成唯一房间码
  let roomCode;
  for (let i = 0; i < 10; i++) {
    roomCode = generateRoomCode();
    const { data } = await window.supabase.from('rooms').select('id').eq('room_code', roomCode);
    if (!data || data.length === 0) break;
  }

  const { data: rooms, error } = await supabase
    .from('rooms')
    .insert({
      room_code: roomCode,
      host_nickname: state.myNickname,
      match_mode: 'match',
      status: 'waiting',
      current_player_index: 0,
      round_number: 1,
      phase: 'choose_type',
      min_players: 2,
      max_players: 8,
    })
    .select();

  if (error) return false;

  const room = rooms[0];
  state.roomId = room.id;
  state.roomCode = room.room_code;
  state.isHost = true;

  // 插入自己
  const { data: me, error: perr } = await supabase
    .from('players')
    .insert({
      room_id: room.id,
      nickname: state.myNickname,
      color: state.myColor,
    })
    .select();

  if (perr) return false;
  state.myId = me[0].id;

  await setupRealtime();
  await loadPlayers();
  return true;
}

// 自己是房主，等别人加入
function waitForMatch() {
  updateMatchingStatus('房间已创建，等待对手加入...');
  // 开始 Realtime 已经 setup 了，players 表变化会触发 autoCheckStart
  enterRoomView();
}

// 检查是否够人 → 自动开始
async function autoCheckStart() {
  if (state.game.status !== 'waiting') return;

  const { data: count } = await supabase
    .from('room_player_counts')
    .select('*')
    .eq('room_id', state.roomId)
    .maybeSingle();

  if (!count) return;

  const { data: room } = await supabase
    .from('rooms')
    .select()
    .eq('id', state.roomId)
    .maybeSingle();

  if (!room) return;

  if (count.player_count >= room.min_players) {
    // 够人了！自动开始（所有人都能触发，但只有第一个会成功）
    // 加个乐观锁：只有 status=waiting 时才更新
    const { error } = await supabase
      .from('rooms')
      .update({ status: 'playing' })
      .eq('id', state.roomId)
      .eq('status', 'waiting');

    if (!error) {
      await autoStartGame();
    }
  }
}

async function autoStartGame() {
  state.isHost = true; // 第一个人（创建房间的）被认为房主，也可以让第一个加入的当
  // 但 autoStartGame 谁调用都可以，房主权限共享

  // 加载最新玩家
  await loadPlayers();

  // 打乱顺序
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

  if (!error) {
    showToast('游戏开始！', 'success');
    enterGameView();
  }
}

/* ============================================
   手动创建 / 加入房间
   ============================================ */
async function createManualRoom() {
  if (!ensureSupabase()) return;
  const nickname = document.getElementById('hostName').value.trim() || randomNickname();
  state.myNickname = nickname;
  state.isMatchMode = false;
  state.isHost = true;

  let roomCode;
  for (let i = 0; i < 10; i++) {
    roomCode = generateRoomCode();
    const { data } = await window.supabase.from('rooms').select('id').eq('room_code', roomCode);
    if (!data || data.length === 0) break;
  }

  const { data: rooms, error } = await supabase
    .from('rooms')
    .insert({
      room_code: roomCode,
      host_nickname: nickname,
      match_mode: 'private',
      status: 'waiting',
    })
    .select();

  if (error) { showToast('创建失败', 'error'); return; }

  state.roomCode = roomCode;
  state.roomId = rooms[0].id;

  const { data: me } = await supabase
    .from('players')
    .insert({
      room_id: state.roomId,
      nickname,
      color: state.myColor,
    })
    .select();

  state.myId = me[0].id;
  await setupRealtime();
  enterRoomView();
  showToast('房间创建！', 'success');
}

async function joinManualRoom() {
  if (!ensureSupabase()) return;
  const nickname = document.getElementById('joinName').value.trim() || randomNickname();
  const code = document.getElementById('joinCode').value.trim();

  if (!code || code.length !== 6) return showToast('请输入 6 位房间码', 'error');

  state.myNickname = nickname;
  state.isMatchMode = false;

  const { data: rooms, error } = await supabase
    .from('rooms')
    .select()
    .eq('room_code', code);

  if (error || !rooms || rooms.length === 0) return showToast('房间不存在', 'error');
  if (rooms[0].status === 'ended') return showToast('游戏已结束', 'error');

  const room = rooms[0];
  state.roomCode = code;
  state.roomId = room.id;

  const { data: me } = await supabase
    .from('players')
    .insert({
      room_id: state.roomId,
      nickname,
      color: state.myColor,
    })
    .select();

  state.myId = me[0].id;
  state.isHost = (room.host_nickname === state.myNickname);

  await setupRealtime();
  await loadPlayers();

  if (room.status === 'playing') {
    syncGameFromDb(room);
    enterGameView();
  } else {
    enterRoomView();
  }

  showToast('加入成功！', 'success');
}

/* ============================================
   Realtime
   ============================================ */
async function setupRealtime() {
  const channel = window.supabase.channel(`room-${state.roomCode}`, {
    config: { presence: { key: state.roomCode } },
  });

  channel
    .on('presence', { event: 'sync' }, () => loadPlayers())
    .on('presence', { event: 'join' }, () => {
      loadPlayers();
      // 匹配模式下检查够人没
      if (state.isMatchMode && state.game.status === 'waiting') {
        setTimeout(autoCheckStart, 800); // 等 players 表写完
      }
    })
    .on('presence', { event: 'leave' }, () => loadPlayers())
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({ id: state.myId, nickname: state.myNickname, color: state.myColor });
      }
    });

  state.channel = channel;

  // rooms 表
  state.roomsSub = supabase
    .channel(`rooms-${state.roomCode}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'rooms', filter: `id=eq.${state.roomId}` },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          showToast('房间已删除', 'error');
          cleanup(); showPage('hall');
          return;
        }
        syncGameFromDb(payload.new);
        if (payload.new.status === 'playing') enterGameView();
        else if (payload.new.status === 'waiting') enterRoomView();
        else if (payload.new.status === 'ended') {
          showToast('游戏结束', 'success');
          cleanup(); showPage('hall');
        } else enterGameView();
      }
    )
    .subscribe();

  // players 表
  state.playersSub = supabase
    .channel(`players-${state.roomCode}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'players', filter: `room_id=eq.${state.roomId}` },
      async () => {
        await loadPlayers();
        // 匹配模式 + 等待中 → 检查够人没
        if (state.isMatchMode && state.game.status === 'waiting') {
          setTimeout(autoCheckStart, 500);
        }
      }
    )
    .subscribe();
}

async function cleanup() {
  if (state.channel) {
    try { await state.channel.track({ id: state.myId, nickname: state.myNickname, color: state.myColor, leave: true }); } catch (e) {}
    await state.channel.unsubscribe(); state.channel = null;
  }
  if (state.roomsSub) { await state.roomsSub.unsubscribe(); state.roomsSub = null; }
  if (state.playersSub) { await state.playersSub.unsubscribe(); state.playersSub = null; }
  if (state.matchPollTimer) { clearInterval(state.matchPollTimer); state.matchPollTimer = null; }
}

/* ============================================
   数据同步
   ============================================ */
async function loadPlayers() {
  const { data, error } = await supabase
    .from('players')
    .select('*')
    .eq('room_id', state.roomId)
    .order('joined_at');

  if (error) return;

  const presState = state.channel ? state.channel.presenceState() : {};
  const onlineSet = new Set(Object.values(presState).flat().map(p => p.id));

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
  updateMatchingView();
}

function syncGameFromDb(row) {
  if (!row) return;
  state.game.status = row.status;
  state.game.phase = row.phase;
  state.game.roundNumber = row.round_number;
  state.game.currentPlayerIndex = row.current_player_index;
  state.game.questionType = row.question_type;
  state.game.questionContent = row.question_content;

  if (row.player_order && Array.isArray(row.player_order)) {
    state.playerOrder = row.player_order;
    reorderPlayers();
  }
}

/* ============================================
   匹配等待页
   ============================================ */
function enterMatchingView() {
  showPage('matching');
  document.getElementById('matchingPlayers').innerHTML = '';
  document.getElementById('btnCancelMatch').style.display = 'block';
}

function updateMatchingStatus(text) {
  document.getElementById('matchingStatus').textContent = text;
}

function updateMatchingView() {
  const box = document.getElementById('matchingPlayers');
  if (!box) return;
  if (state.players.length > 0) {
    box.innerHTML = `🤝 已有 ${state.players.length} 人准备就绪<br /><span class="sub" style="color:#888">等待更多对手加入...</span>`;
  }
}

function bindMatchingEvents() {
  document.getElementById('btnCancelMatch').addEventListener('click', cancelMatch);
}

async function cancelMatch() {
  if (state.myId && state.roomId) {
    // 移除自己
    await window.supabase.from('players').delete().eq('id', state.myId);
    // 如果自己是房主且房间没人了，清理房间
    const { data: remaining } = await supabase
      .from('players').select('id').eq('room_id', state.roomId);
    if (!remaining || remaining.length === 0) {
      await window.supabase.from('rooms').delete().eq('id', state.roomId);
    }
  }
  await cleanup();
  resetState();
  showPage('hall');
}

/* ============================================
   房间页
   ============================================ */
function enterRoomView() {
  showPage('room');
  document.getElementById('playerCount').textContent = `(${state.players.length})`;

  // 自动匹配 vs 手动
  const codeBox = document.getElementById('roomCodeBox');
  const matchBadge = document.getElementById('matchBadge');
  if (state.isMatchMode) {
    codeBox.style.display = 'none';
    matchBadge.style.display = 'block';
  } else {
    codeBox.style.display = 'flex';
    matchBadge.style.display = 'none';
    document.getElementById('roomCode').textContent = state.roomCode;
  }

  renderPlayers();

  const hint = document.getElementById('waitingHint');
  const startBtn = document.getElementById('btnStartGame');
  document.getElementById('needCount').textContent = 2;

  if (state.isMatchMode) {
    // 匹配模式：自动开始，房主也能手动点
    if (state.players.length >= 2) {
      hint.innerHTML = `🤝 已凑齐！<br /><span class="sub">点击下方或自动开始游戏</span>`;
    } else {
      hint.innerHTML = `等待更多玩家加入...<br /><span class="sub">还需要 ${2 - state.players.length} 人</span>`;
    }
    // 房主可以手动点开始，其他人只能等自动
    if (state.isHost && state.players.length >= 2) {
      hint.style.display = 'none';
      startBtn.style.display = 'block';
    } else {
      hint.style.display = 'block';
      startBtn.style.display = 'none';
    }
  } else {
    // 手动模式
    if (state.isHost && state.players.length >= 2) {
      hint.style.display = 'none';
      startBtn.style.display = 'block';
    } else if (state.isHost) {
      hint.innerHTML = `等待更多玩家加入...<br /><span class="sub">至少 2 人才能开始</span>`;
      hint.style.display = 'block';
      startBtn.style.display = 'none';
    } else {
      hint.innerHTML = `房主还没开始...<br /><span class="sub">${state.players.length} 人已加入</span>`;
      hint.style.display = 'block';
      startBtn.style.display = 'none';
    }
  }
}

function renderPlayers() {
  // 房间页
  const roomList = document.getElementById('playersList');
  if (roomList && document.getElementById('room').classList.contains('active')) {
    roomList.innerHTML = state.players.map(p => `
      <div class="player-item">
        <div class="player-avatar" style="background:${p.color}">${p.nickname[0]}</div>
        <span class="player-name">${p.nickname}</span>
        ${p.isHost ? '<span class="player-host-badge">👑 房主</span>' : ''}
      </div>
    `).join('');
  }

  // 游戏页
  const miniList = document.getElementById('miniPlayers');
  if (miniList && document.getElementById('game').classList.contains('active')) {
    miniList.innerHTML = state.players.map((p, i) => `
      <div class="mini-player ${i === state.game.currentPlayerIndex ? 'current' : ''}">
        <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color}"></span>
        ${p.nickname}${p.isHost ? ' 👑' : ''}
      </div>
    `).join('');
  }
}

function bindRoomEvents() {
  document.getElementById('btnLeaveRoom').addEventListener('click', leaveRoom);
  document.getElementById('btnCopyCode').addEventListener('click', () => {
    navigator.clipboard.writeText(state.roomCode).then(() => showToast('已复制', 'success'));
  });
  document.getElementById('btnStartGame').addEventListener('click', () => {
    // 手动点 = 跟 autoStartGame 一样
    autoStartGame();
  });
}

async function leaveRoom() {
  if (state.myId) await window.supabase.from('players').delete().eq('id', state.myId);
  // 如果房间空了，清理
  const { data: remaining } = await window.supabase.from('players').select('id').eq('room_id', state.roomId);
  if (!remaining || remaining.length === 0) {
    await window.supabase.from('rooms').delete().eq('id', state.roomId);
  } else if (state.isHost) {
    await window.supabase.from('rooms').update({ status: 'ended' }).eq('id', state.roomId);
  }
  await cleanup(); resetState(); showPage('hall');
  showToast('已退出', 'success');
}

function resetState() {
  state.roomCode = null; state.roomId = null; state.playerOrder = null;
  state.players = []; state.isHost = false; state.isMatchMode = false;
  state.game = { status: 'waiting', phase: 'choose_type', roundNumber: 1, currentPlayerIndex: 0, questionType: null, questionContent: null };
}

/* ============================================
   游戏页
   ============================================ */
function enterGameView() {
  showPage('game');
  renderPlayers();
  document.getElementById('roundNumber').textContent = state.game.roundNumber;
  const cur = state.players[state.game.currentPlayerIndex];
  document.getElementById('currentPlayerInfo').textContent = `🎯 轮到：${cur ? cur.nickname : '-'}`;

  ['phaseChoose', 'phaseQuestion', 'phaseSpectate'].forEach(id => {
    document.getElementById(id).style.display = 'none';
  });
  document.getElementById('questionActions').style.display = 'none';
  document.getElementById('btnNextRound').style.display = 'none';

  if (isCurrentPlayer()) {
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
    box.innerHTML = `<strong>${curName}</strong> 正在选择真心话还是大冒险...<br /><span style="color:#666;font-size:0.9em;">稍等片刻~</span>`;
  } else {
    const t = state.game.questionType;
    const emoji = t === 'truth' ? '💬' : '🔥';
    box.innerHTML = `
      <div style="margin-bottom:12px;">${emoji} ${t === 'truth' ? '真心话' : '大冒险'}</div>
      <div style="font-size:1.2em;">${state.game.questionContent}</div>
      <div style="color:#888;margin-top:16px;font-size:0.9em;">— ${curName} 来挑战吧！</div>
    `;
  }
}

function bindGameEvents() {
  document.getElementById('btnBackHall').addEventListener('click', leaveRoom);
  document.querySelectorAll('.btn-choice').forEach(btn => {
    btn.addEventListener('click', () => onChooseType(btn.dataset.type));
  });
  document.getElementById('btnSkip').addEventListener('click', () => onAction('skip'));
  document.getElementById('btnDone').addEventListener('click', () => onAction('done'));
  document.getElementById('btnNextRound').addEventListener('click', nextRound);
}

/* ============================================
   游戏动作
   ============================================ */
async function onChooseType(type) {
  if (!isCurrentPlayer()) return;

  const { data, error } = await supabase
    .from('questions')
    .select('content')
    .eq('type', type)
    .order('random()')
    .limit(1);

  if (error || !data || data.length === 0) {
    showToast('题库加载失败', 'error'); return;
  }

  const content = data[0].content;
  const { error: uerr } = await supabase
    .from('rooms')
    .update({ phase: 'question', question_type: type, question_content: content })
    .eq('id', state.roomId);

  if (uerr) { showToast('更新失败', 'error'); return; }

  state.game.phase = 'question';
  state.game.questionType = type;
  state.game.questionContent = content;
  enterGameView();
}

async function onAction(result) {
  if (!isCurrentPlayer()) return;

  await window.supabase.from('game_log').insert({
    room_id: state.roomId,
    player_nickname: state.myNickname,
    action: result === 'done' ? '✅ 完成' : '⏭️ 跳过',
    detail: state.game.questionContent,
  });

  const { error } = await supabase
    .from('rooms').update({ phase: 'done' }).eq('id', state.roomId);

  if (error) { showToast('更新失败', 'error'); return; }
  state.game.phase = 'done';
  enterGameView();
}

async function nextRound() {
  if (!isCurrentPlayer() && !state.isHost) return;

  const nextIndex = (state.game.currentPlayerIndex + 1) % state.players.length;
  const isLoop = nextIndex === 0;

  const { error } = await supabase
    .from('rooms')
    .update({
      current_player_index: nextIndex,
      round_number: isLoop ? state.game.roundNumber + 1 : state.game.roundNumber,
      phase: 'choose_type',
      question_type: null,
      question_content: null,
    })
    .eq('id', state.roomId);

  if (error) { showToast('更新失败', 'error'); return; }

  showToast(isLoop ? `第 ${state.game.roundNumber + 1} 轮！` : '继续！', 'success');
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 启动
init();

} // end of __APP_LOADED__ check
