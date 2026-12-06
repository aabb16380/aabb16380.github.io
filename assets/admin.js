/* ============================================================
   管理员模式
   · 菜单里的「管理员」→ 输入密钥 → 绑定浏览器并登录
   · 解锁后：发布文章 / 编辑文章 / 删除文章 / 删除评论
   ============================================================ */
(function () {
  'use strict';

  var cfg = (window.ZJ_CONFIG && window.ZJ_CONFIG.comments) || {};
  var base = (cfg.supabaseUrl || '').replace(/\/+$/, '');
  var key = cfg.supabaseAnonKey || '';
  if (!base || !key) return;   // 没配 Supabase 就完全不出现管理员入口

  var TOKEN_KEY = 'zj_admin_token';
  var BROWSER_KEY = 'zj_admin_browser';
  var CATS = window.ZJ_CATS || [];

  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY) || null; } catch (e) {}

  var headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };

  /* ---------------- 工具 ---------------- */
  function rpc(name, payload) {
    return fetch(base + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload || {})
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
      }
      return r.text().then(function (t) { return t ? JSON.parse(t) : true; });
    });
  }

  function el(tag, attrs, html) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    if (html != null) n.innerHTML = html;
    return n;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* ---------------- 状态 ---------------- */
  window.ZJ_ADMIN = { active: false, token: null };

  function setActive(on) {
    window.ZJ_ADMIN.active = !!on;
    window.ZJ_ADMIN.token = on ? token : null;
    document.body.classList.toggle('admin-mode', !!on);
    var link = document.getElementById('admin-link');
    if (link) link.textContent = on ? '退出管理' : '管理员';
    var bar = document.getElementById('admin-bar');
    if (on && !bar) {
      bar = el('div', { class: 'admin-bar', id: 'admin-bar' },
        '<button type="button" class="admin-exit" id="admin-ip">在线与登录 IP</button>' +
        '<button type="button" class="admin-exit" id="admin-exit">退出</button>');
      document.body.insertBefore(bar, document.body.firstChild);
      bar.querySelector('#admin-ip').addEventListener('click', openActivity);
      bar.querySelector('#admin-exit').addEventListener('click', function () { signOut(false); });
    } else if (!on && bar) {
      bar.remove();
    }
    if (on) {
      mountAdminActions();
    } else {
      var activity = document.getElementById('admin-activity');
      if (activity) activity.remove();
      unmountAdminActions();
    }
  }

  function clearSession() {
    token = null;
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    setActive(false);
  }

  var signingOut = false;
  function signOut(unbind) {
    if (!token || signingOut) return;
    signingOut = true;
    rpc(unbind ? 'admin_unbind' : 'admin_logout', { p_token: token })
      .then(function (result) {
        if (unbind && result !== true) throw new Error('unbind');
        clearSession();
        location.reload();
      })
      .catch(function () {
        alert(unbind ? '解除绑定失败，请刷新后重试。' : '退出失败，请检查网络后重试。');
      })
      .finally(function () { signingOut = false; });
  }

  function openActivity() {
    if (document.getElementById('admin-activity')) return;
    var mask = el('div', { class: 'admin-mask', id: 'admin-activity' });
    mask.innerHTML =
      '<div class="admin-dialog admin-dialog-wide" role="dialog" aria-modal="true" aria-label="在线与登录 IP">' +
        '<h3>在线与登录 IP</h3>' +
        '<p class="admin-hint">页面可见时每分钟上报一次，5 分钟内有上报显示为在线。近期在线按管理员和 IP 去重，最多显示 200 条。</p>' +
        '<p class="admin-hint" id="admin-activity-status" role="status"></p>' +
        '<div id="admin-activity-records" role="region" aria-label="IP 记录" tabindex="0" style="max-height:50vh;overflow:auto"></div>' +
        '<p class="admin-hint">IP 属地为估算。<a href="https://db-ip.com/" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a></p>' +
        '<div class="admin-actions">' +
          '<button type="button" class="btn ghost" id="admin-unbind">解除绑定并退出</button>' +
          '<button type="button" class="btn ghost" id="admin-refresh">刷新</button>' +
          '<button type="button" class="btn primary" id="admin-activity-close">关闭</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    var status = mask.querySelector('#admin-activity-status');
    var records = mask.querySelector('#admin-activity-records');
    var refresh = mask.querySelector('#admin-refresh');
    var closeButton = mask.querySelector('#admin-activity-close');
    function close() {
      mask.remove();
      var opener = document.getElementById('admin-ip');
      if (opener) opener.focus();
    }

    function appendRecords(title, rows, empty, showOnline) {
      records.appendChild(el('h4', { text: title }));
      if (!rows.length) {
        records.appendChild(el('p', { class: 'admin-hint', text: empty }));
        return;
      }
      var list = el('ul');
      rows.forEach(function (row) {
        var time = new Date(row.seen_at).toLocaleString('zh-CN');
        var item = el('li', { text: row.label + ' · ' + (row.ip || 'IP 未获取') + ' · ' });
        var region = el('span', { text: row.ip ? '查询属地中' : '属地未知' });
        item.appendChild(region);
        item.appendChild(document.createTextNode(' · ' + time + (showOnline ? (row.online ? ' · 在线' : ' · 已离线') : '')));
        list.appendChild(item);
        if (row.ip) {
          import('./ip-region.js?v=dbip-202612')
            .then(function (geo) { return geo.ipRegion(row.ip); })
            .then(function (name) { region.textContent = name || '属地未知'; })
            .catch(function () { region.textContent = '属地暂不可用'; });
        }
      });
      records.appendChild(list);
    }

    function load() {
      var requestToken = token;
      if (!requestToken || refresh.disabled) return;
      refresh.disabled = true;
      status.textContent = '正在读取…';
      var payload = { p_token: requestToken };
      var recent = rpc('admin_recent_ip_activity', payload).catch(function () { return null; });
      Promise.all([rpc('admin_ip_activity', payload), recent])
        .then(function (result) {
          if (requestToken !== token) return;
          var data = result[0];
          var history = result[1];
          records.replaceChildren();
          if (history) {
            appendRecords('近期在线', history, '暂无近期在线记录', true);
          } else {
            appendRecords('当前在线', data.online, '暂无在线管理员');
          }
          appendRecords('成功登录记录（近 90 天，最多 100 条）', data.logins, '暂无登录记录');
          status.textContent = history ? '' : '近期在线历史暂不可用。';
        })
        .catch(function () { status.textContent = '读取失败，请刷新重试。'; })
        .finally(function () { refresh.disabled = false; });
    }

    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    mask.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    closeButton.addEventListener('click', close);
    refresh.addEventListener('click', load);
    mask.querySelector('#admin-unbind').addEventListener('click', function () {
      if (confirm('解除当前密钥与此浏览器的绑定并退出？之后可用同一密钥绑定新浏览器。')) {
        signOut(true);
      }
    });
    closeButton.focus();
    load();
  }

  /* ---------------- 登录弹窗 ---------------- */
  function openLogin() {
    var mask = el('div', { class: 'admin-mask', id: 'admin-mask' });
    mask.innerHTML =
      '<div class="admin-dialog admin-dialog-lg" role="dialog" aria-modal="true" aria-label="管理员登录">' +
        '<h3>管理员登录</h3>' +
        '<p class="admin-hint">首次登录会将密钥绑定到当前浏览器。登录会记录 IP 和时间，退出前会保持登录。</p>' +
        '<div class="admin-intro">' +
          '<h4>管理员能做什么</h4>' +
          '<ul>' +
            '<li>发布、编辑、删除文章</li>' +
            '<li>新增／删除名言，并调整内容</li>' +
            '<li>新增／删除事迹</li>' +
            '<li>删除图集里的图片、修改文章阅读数</li>' +
            '<li>编辑经历（时间线）的节点</li>' +
            '<li>删除任何人的评论</li>' +
            '<li>查看管理员在线 IP 和登录记录</li>' +
          '</ul>' +
          '<h4>怎么拿到密钥</h4>' +
          '<p>请向站点负责人领取专用管理员密钥。换浏览器前，可在「在线与登录 IP」中解除绑定。</p>' +
        '</div>' +
        '<input class="admin-input" id="admin-key-input" aria-label="管理员密钥" type="password" autocomplete="current-password" maxlength="100">' +
        '<p class="admin-error" id="admin-error"></p>' +
        '<div class="admin-actions">' +
          '<button type="button" class="btn ghost" id="admin-cancel">取消</button>' +
          '<button type="button" class="btn primary" id="admin-ok">进入</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    var input = mask.querySelector('#admin-key-input');
    var errEl = mask.querySelector('#admin-error');
    var okBtn = mask.querySelector('#admin-ok');
    input.focus();

    function close() { if (!okBtn.disabled) mask.remove(); }
    function submit() {
      if (okBtn.disabled) return;
      var v = input.value.trim().toUpperCase();
      if (!v) { errEl.textContent = '请输入密钥'; return; }
      var browserId;
      try {
        browserId = localStorage.getItem(BROWSER_KEY);
        if (!browserId) {
          browserId = crypto.randomUUID();
          localStorage.setItem(BROWSER_KEY, browserId);
        }
      } catch (e) {
        errEl.textContent = '请在 HTTPS 页面打开网站，并允许浏览器保存站点数据。';
        return;
      }
      okBtn.disabled = true;
      errEl.textContent = '校验中…';
      rpc('admin_login', { p_key: v, p_browser: browserId })
        .then(function (res) {
          if (res.status !== 'ok') {
            errEl.textContent = res.status === 'bound'
              ? '此密钥已绑定其他浏览器。请在原浏览器解除绑定。'
              : '密钥无效';
            return;
          }
          localStorage.setItem(TOKEN_KEY, res.token);
          token = res.token;
          mask.remove();
          setActive(true);
        })
        .catch(function () {
          errEl.textContent = '登录失败，请检查网络和浏览器的站点存储设置。';
        })
        .finally(function () { okBtn.disabled = false; });
    }

    okBtn.addEventListener('click', submit);
    mask.querySelector('#admin-cancel').addEventListener('click', close);
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
  }

  /* ---------------- 编辑器 ---------------- */
  function openEditor(post) {
    var isEdit = !!post;
    var p = post || { slug: '', title: '', cat: 'other', date: new Date().toISOString().slice(0, 10), byline: '', excerpt: '', body: '' };

    var mask = el('div', { class: 'admin-mask', id: 'admin-mask' });
    mask.innerHTML =
      '<div class="admin-dialog admin-dialog-wide" role="dialog" aria-modal="true">' +
        '<h3>' + (isEdit ? '编辑文章' : '发布新文章') + '</h3>' +
        '<div class="admin-grid">' +
          '<label>标题<input class="admin-input" id="f-title" value="' + esc(p.title) + '"></label>' +
          '<label>链接标识<input class="admin-input" id="f-slug" value="' + esc(p.slug) + '"' + (isEdit ? ' readonly' : '') + ' placeholder="zhuang-lie-3"></label>' +
          '<label>栏目<select class="admin-input" id="f-cat">' +
            CATS.map(function (c) {
              return '<option value="' + esc(c.key) + '"' + (c.key === p.cat ? ' selected' : '') + '>' + esc(c.name) + '</option>';
            }).join('') +
          '</select></label>' +
          '<label>日期<input class="admin-input" id="f-date" type="date" value="' + esc(p.date) + '"></label>' +
          '<label class="admin-span">落款（可选）<input class="admin-input" id="f-byline" value="' + esc(p.byline || '') + '" placeholder="北京*中 · 高二 8 班 · 赵子涵"></label>' +
          '<label class="admin-span">摘要<input class="admin-input" id="f-excerpt" value="' + esc(p.excerpt || '') + '"></label>' +
          '<label class="admin-span">正文（可写 HTML）<textarea class="admin-input admin-body" id="f-body" rows="10">' + esc(p.body || '') + '</textarea></label>' +
        '</div>' +
        '<p class="admin-error" id="admin-error"></p>' +
        '<div class="admin-actions">' +
          '<button type="button" class="btn ghost" id="admin-cancel">取消</button>' +
          '<button type="button" class="btn primary" id="admin-ok">保存</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    var errEl = mask.querySelector('#admin-error');
    var okBtn = mask.querySelector('#admin-ok');
    mask.querySelector('#admin-cancel').addEventListener('click', function () { mask.remove(); });
    mask.addEventListener('click', function (e) { if (e.target === mask) mask.remove(); });

    okBtn.addEventListener('click', function () {
      var v = function (id) { return (mask.querySelector(id).value || '').trim(); };
      var slug = v('#f-slug').toLowerCase();
      var title = v('#f-title');
      var body = mask.querySelector('#f-body').value;

      if (!title) { errEl.textContent = '标题不能为空'; return; }
      if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(slug)) { errEl.textContent = '链接标识只能用小写字母、数字和短横线'; return; }
      if (!body.trim()) { errEl.textContent = '正文不能为空'; return; }

      okBtn.disabled = true;
      errEl.textContent = '保存中…';
      rpc('admin_save_post', {
        p_token: token, p_slug: slug, p_title: title, p_cat: v('#f-cat'),
        p_date: v('#f-date') || null, p_excerpt: v('#f-excerpt'),
        p_byline: v('#f-byline') || null, p_body: body, p_order: 999
      }).then(function () {
        location.href = 'article.html?slug=' + encodeURIComponent(slug);
      }).catch(function (e) {
        okBtn.disabled = false;
        errEl.textContent = '保存失败：' + (e.message || '未知错误');
      });
    });
  }

  /* ---------------- 页面按钮 ---------------- */
  var mounted = [];

  function addBtn(container, label, cls, onClick) {
    if (!container) return;
    var b = el('button', { type: 'button', class: 'admin-btn ' + (cls || '') }, label);
    b.addEventListener('click', onClick);
    container.appendChild(b);
    mounted.push(b);
  }

  function mountAdminActions() {
    // 先清掉旧的按钮，避免重复挂载
    var olds = document.querySelectorAll('.admin-row');
    for (var i = 0; i < olds.length; i++) olds[i].remove();

    // 文章页：编辑 / 删除
    var head = document.querySelector('.article-head');
    if (head && window.ZJ_CURRENT_POST) {
      var wrap = el('div', { class: 'admin-row' });
      head.appendChild(wrap);
      addBtn(wrap, '编辑这篇', 'admin-btn-edit', function () { openEditor(window.ZJ_CURRENT_POST); });
      addBtn(wrap, '删除', 'admin-btn-del', function () {
        if (!confirm('确定删除《' + window.ZJ_CURRENT_POST.title + '》？')) return;
        rpc('admin_delete_post', { p_token: token, p_slug: window.ZJ_CURRENT_POST.slug })
          .then(function () { location.href = 'index.html#posts'; })
          .catch(function (e) { alert('删除失败：' + e.message); });
      });
    }

    // 列表页：发布新文章
    var postsHead = document.querySelector('#posts .section-head');
    if (postsHead) {
      var bar = el('div', { class: 'admin-row admin-row-list' });
      postsHead.appendChild(bar);
      addBtn(bar, '＋ 发布新文章', 'admin-btn-new', function () { openEditor(null); });
    }

    // 评论区的删除按钮由 comments.js 负责
    window.dispatchEvent(new CustomEvent('zj-admin-change'));
  }

  function unmountAdminActions() {
    mounted.forEach(function (b) { b.remove(); });
    mounted = [];
    var rows = document.querySelectorAll('.admin-row');
    for (var i = 0; i < rows.length; i++) rows[i].remove();
    window.dispatchEvent(new CustomEvent('zj-admin-change'));
  }

  /* ---------------- 启动 ---------------- */
  function injectNav() {
    var nav = document.getElementById('nav');
    if (!nav) return;
    var a = el('a', { href: '#', id: 'admin-link', title: '管理员入口' }, '管理员');
    a.addEventListener('click', function (e) {
      e.preventDefault();
      if (window.ZJ_ADMIN.active) { signOut(false); }
      else if (!document.getElementById('admin-mask')) { openLogin(); }
    });
    // 菜单移到左上角后，管理员入口放到右侧工具区，避免挤在一起
    var tools = document.querySelector('.header-tools');
    if (tools) {
      a.classList.add('admin-link');
      tools.insertBefore(a, tools.firstChild);
    } else {
      nav.appendChild(a);
    }
  }

  var checkingToken = null;
  function refreshPresence() {
    var currentToken = token;
    if (!currentToken || currentToken === checkingToken || document.hidden) return;
    checkingToken = currentToken;
    rpc('admin_presence', { p_token: currentToken })
      .then(function (valid) {
        if (token !== currentToken) return;
        if (!valid) clearSession();
        else if (!window.ZJ_ADMIN.active) setActive(true);
      })
      .catch(function () { /* 下一次活动检查会重试 */ })
      .finally(function () { if (checkingToken === currentToken) checkingToken = null; });
  }

  injectNav();
  refreshPresence();
  window.setInterval(refreshPresence, 60000);
  document.addEventListener('visibilitychange', refreshPresence);
  window.addEventListener('storage', function (e) {
    if (e.storageArea !== localStorage || (e.key !== TOKEN_KEY && e.key !== null)) return;
    token = localStorage.getItem(TOKEN_KEY);
    setActive(false);
    refreshPresence();
  });

  // 文章渲染完成后（异步），如果已是管理员，补挂编辑/删除按钮
  window.addEventListener('zj-post-ready', function () {
    if (window.ZJ_ADMIN.active) mountAdminActions();
  });
})();
