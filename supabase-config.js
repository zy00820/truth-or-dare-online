// ============================================
// Supabase 配置
// 把下面两个常量改成你自己的 Supabase 项目信息
// Project Settings → API 页面获取
// ============================================

(function initSupabase() {
  // 防重复加载（浏览器插件/二次渲染会重复执行脚本）
  if (window.__SUPABASE_DONE__) return;
  window.__SUPABASE_DONE__ = true;

  const SUPABASE_URL = 'https://YOUR-PROJECT.supabase.co';
  const SUPABASE_ANON_KEY = 'YOUR-ANON-PUBLIC-KEY';

  // 校验是否填了真实配置
  const isConfigured =
    !!SUPABASE_URL &&
    !SUPABASE_URL.includes('YOUR-PROJECT') &&
    !SUPABASE_URL.includes('localhost') &&
    !!SUPABASE_ANON_KEY &&
    !SUPABASE_ANON_KEY.includes('YOUR-ANON');

  window.SUPABASE_READY = false;

  if (isConfigured && window.supabase && typeof window.supabase.createClient === 'function') {
    const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      realtime: { params: { eventsPerSecond: 10 } },
    });
    // 覆盖 window.supabase 为 client 实例，让 app.js 里的 supabase.from(...) 能直接用
    window.supabase = client;
    window.SUPABASE_READY = true;
    console.log('[supabase] ✅ 客户端初始化成功');
  } else {
    console.warn('[supabase] ⚠️ 未配置真实 URL/Key，请编辑 supabase-config.js');
    // 保留 window.supabase 为 UMD 库对象（app.js 会检测 SUPABASE_READY 并降级）
  }
})();
