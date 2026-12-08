-- ============================================
-- 真心话大冒险联机游戏 - Supabase 数据库脚本
-- 在 Supabase SQL Editor 中执行即可
-- ============================================

-- 1. 房间表
create table if not exists rooms (
  id uuid primary key default gen_random_uuid(),
  room_code varchar(6) unique not null,
  host_nickname varchar(20) not null,
  status varchar(20) default 'waiting',
  current_player_index int default 0,
  round_number int default 1,
  phase varchar(20) default 'choose_type',
  question_type varchar(10),
  question_content text,
  player_order uuid[] default '{}',  -- 玩家顺序（打乱后的 players.id 数组）
  created_at timestamptz default now()
);

-- 2. 玩家表
create table if not exists players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references rooms(id) on delete cascade,
  nickname varchar(20) not null,
  color varchar(7),
  joined_at timestamptz default now()
);

-- 3. 题库
create table if not exists questions (
  id uuid primary key default gen_random_uuid(),
  content text not null,
  type varchar(10) not null check (type in ('truth', 'dare')),
  difficulty int default 1 check (difficulty in (1, 2, 3)),
  created_at timestamptz default now()
);

-- 4. 游戏日志（可选，用于记录每一轮发生了什么）
create table if not exists game_log (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references rooms(id) on delete cascade,
  player_nickname varchar(20),
  action text,
  detail text,
  created_at timestamptz default now()
);

-- ============================================
-- 启用 Realtime（让前端能实时收到数据库变化）
-- ============================================
-- 在 Supabase Dashboard → Database → Replication → supabase_realtime 中，
-- 勾选 rooms 和 players 表即可，或执行：
-- alter publication supabase_realtime add table rooms, players, game_log;

-- ============================================
-- RLS 策略（Row Level Security）
-- 允许所有人读写（匿名模式）
-- 如果你想加权限控制可以自己加
-- ============================================

-- rooms 表策略
alter table rooms enable row level security;

drop policy if exists "rooms select" on rooms;
create policy "rooms select" on rooms for select using (true);

drop policy if exists "rooms insert" on rooms;
create policy "rooms insert" on rooms for insert with check (true);

drop policy if exists "rooms update" on rooms;
create policy "rooms update" on rooms for update using (true);

drop policy if exists "rooms delete" on rooms;
create policy "rooms delete" on rooms for delete using (true);

-- players 表策略
alter table players enable row level security;

drop policy if exists "players select" on players;
create policy "players select" on players for select using (true);

drop policy if exists "players insert" on players;
create policy "players insert" on players for insert with check (true);

drop policy if exists "players update" on players;
create policy "players update" on players for update using (true);

drop policy if exists "players delete" on players;
create policy "players delete" on players for delete using (true);

-- questions 表策略（只读，由 SQL 脚本初始化）
alter table questions enable row level security;

drop policy if exists "questions select" on questions;
create policy "questions select" on questions for select using (true);

-- game_log 表策略
alter table game_log enable row level security;

drop policy if exists "game_log all" on game_log;
create policy "game_log all" on game_log for all using (true) with check (true);

-- ============================================
-- 初始化题库
-- ============================================

-- 真心话
insert into questions (content, type, difficulty) values
('你最近一次说谎是什么时候？为什么？', 'truth', 1),
('你暗恋过在场的某个人吗？是谁？', 'truth', 2),
('说一件你从未告诉过任何人的事', 'truth', 3),
('你最尴尬的经历是什么？', 'truth', 2),
('你人生中最后悔的一个决定？', 'truth', 2),
('你最害怕的是什么？', 'truth', 1),
('你手机里藏着什么秘密？', 'truth', 3),
('你最喜欢在场谁？为什么？', 'truth', 2),
('你最近有在偷偷喜欢谁吗？', 'truth', 2),
('你小时候做过最荒唐的事是什么？', 'truth', 1),
('你最讨厌在场谁？为什么？', 'truth', 3),
('你觉得自己最大的缺点是什么？', 'truth', 1),
('说一个你对身边人从未说过的真心话', 'truth', 2),
('你最近一次哭是什么时候？为什么？', 'truth', 2),
('你有什么不可告人的癖好？', 'truth', 3),
('你最想跟在场谁约会？', 'truth', 2),
('你会选谁当你的救命恩人？', 'truth', 1),
('你觉得在场谁最让你惊喜？', 'truth', 2),
('如果让你给在场的人打分（10分制），你会给每个人打几分？', 'truth', 3),
('你最近最大的烦恼是什么？', 'truth', 2),
('说一个只有你自己知道的小秘密', 'truth', 3),
('你对自己现在的生活满意吗？', 'truth', 2),
('你最想改掉的一个习惯？', 'truth', 1),
('你人生中最开心的时刻？', 'truth', 1),
('你觉得在场谁最像你？', 'truth', 2);

-- 大冒险
insert into questions (content, type, difficulty) values
('对右边的人说一句土味情话', 'dare', 1),
('做 10 个俯卧撑 / 深蹲', 'dare', 1),
('模仿左边的人的一个习惯动作', 'dare', 1),
('唱一首歌的高潮部分', 'dare', 2),
('给在场每个人发一条微信"我想你了"', 'dare', 3),
('原地转 10 圈然后走直线', 'dare', 2),
('用脚写一个"我"字', 'dare', 2),
('给大家讲一个笑话，必须让至少一个人笑', 'dare', 1),
('做一个你最夸张的鬼脸，保持 10 秒', 'dare', 1),
('让左边的人给自己化一个妆（用手机P图也可）', 'dare', 3),
('用奇怪的语调念一句台词', 'dare', 1),
('对在场颜值最高的人鞠躬说"大人饶命"', 'dare', 1),
('给对面的人按摩肩膀 30 秒', 'dare', 2),
('模仿在场一个人的说话方式让大家猜', 'dare', 2),
('给大家跳一段舞（随便什么舞）', 'dare', 2),
('打电话给通讯录第五个人说"我喜欢你"', 'dare', 3),
('用肚皮唱一首歌', 'dare', 3),
('让在场所有人轮流拍你一下', 'dare', 2),
('闭着眼让左边的人喂你一口东西', 'dare', 3),
('给在场的人唱一首情歌，指定对象', 'dare', 2),
('大声喊三遍"我是笨蛋"', 'dare', 1),
('做一个尴尬的姿势拍照发给群里', 'dare', 3),
('连续说三遍绕口令"四是四，十是十"', 'dare', 1),
('给在场每个人起一个搞笑的外号', 'dare', 2),
('学一种动物叫，让大家猜是什么动物', 'dare', 1);

-- ============================================
-- 生成 6 位房间码的函数
-- ============================================
create or replace function generate_room_code() returns varchar as $$
begin
  return lpad(floor(random() * 1000000)::int::text, 6, '0');
end;
$$ language plpgsql;
