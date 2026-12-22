/* 潮汐 × 湖心垂钓 —— 通用账号/云同步客户端
 * 放在每个游戏站点根目录，在游戏脚本之前加载。
 * 配置（window.THTH_AUTH_CONFIG）：
 *   game: 'tide' | 'fishing'
 *   saveKey: 可选，默认 tide.save.v2 / lakeFishingSaveV1
 *   apiBase: 可选，例如 https://api.thtide.dpdns.org
 */
(function () {
  'use strict';

  var DEFAULT_SAVE_KEYS = { tide: 'tide.save.v2', fishing: 'lakeFishingSaveV1' };
  var CONFIG = window.THTH_AUTH_CONFIG || {};
  var GAME = CONFIG.game === 'fishing' ? 'fishing' : 'tide';
  var SAVE_KEY = CONFIG.saveKey || DEFAULT_SAVE_KEYS[GAME];
  var THEME = CONFIG.theme || (GAME === 'fishing' ? 'light' : 'dark');
  var TOKEN_KEY = 'thth.auth.token.v1';
  var USER_KEY = 'thth.auth.user.v1';
  var META_KEY = 'thth.auth.meta.v1:' + GAME;
  var COOKIE_NAME = 'thth_session';
  var PUSH_DELAY = 700;

  function computeApiBase() {
    if (CONFIG.apiBase) return String(CONFIG.apiBase).replace(/\/+$/, '');
    var host = location.hostname || '';
    var local = location.protocol === 'file:' ||
      /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host);
    if (local) {
      return 'http://' + (host || 'localhost') + ':8787';
    }
    return 'https://api.thtide.dpdns.org';
  }

  var API_BASE = computeApiBase();
  var state = {
    user: null,
    token: '',
    offline: false,
    syncing: false,
    busy: false,
    lastError: '',
    booted: false
  };
  var bootResolve = null;
  var pushTimer = null;
  var pushing = false;
  var pushAgain = false;
  var ui = null;
  var uiMode = 'login';

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }
  function storageDel(key) {
    try { window.localStorage.removeItem(key); } catch (e) {}
  }
  function readJSON(key, fallback) {
    var raw = storageGet(key);
    if (!raw) return fallback;
    try {
      var value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : fallback;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { storageSet(key, JSON.stringify(value)); } catch (e) {}
  }
  function readCookie(name) {
    try {
      var raw = document.cookie || '';
      var parts = raw.split(';');
      for (var i = 0; i < parts.length; i++) {
        var item = parts[i].replace(/^\s+/, '');
        if (item.indexOf(name + '=') === 0) {
          var v = item.slice(name.length + 1);
          try { return decodeURIComponent(v); } catch (e) { return v; }
        }
      }
    } catch (e) {}
    return '';
  }
  function expireCookie() {
    try {
      var base = COOKIE_NAME + '=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';
      document.cookie = base;
      var host = location.hostname || '';
      if (host === 'thtide.dpdns.org' || host.slice(-17) === '.thtide.dpdns.org') {
        document.cookie = base + '; Domain=.thtide.dpdns.org';
      }
    } catch (e) {}
  }
  function getToken() {
    var cookieToken = readCookie(COOKIE_NAME);
    var storedToken = storageGet(TOKEN_KEY) || '';
    if (cookieToken) {
      if (storedToken !== cookieToken) storageSet(TOKEN_KEY, cookieToken);
      return cookieToken;
    }
    return storedToken;
  }
  function clearLocalSession() {
    storageDel(TOKEN_KEY);
    storageDel(USER_KEY);
  }
  function cacheUser(user) {
    if (user && user.id) writeJSON(USER_KEY, { id: user.id, name: user.name, createdAt: user.createdAt || '' });
  }
  function hashCode(str) {
    var h1 = 0x811c9dc5;
    var h2 = 0x9e3779b9;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 16777619);
      h2 ^= code + i;
      h2 = Math.imul(h2, 2246822519);
    }
    return ('00000000' + (h1 >>> 0).toString(16)).slice(-8) + ('00000000' + (h2 >>> 0).toString(16)).slice(-8) + ':' + str.length;
  }
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
      var parts = [];
      for (var i = 0; i < value.length; i++) parts.push(stableStringify(value[i]));
      return '[' + parts.join(',') + ']';
    }
    var keys = Object.keys(value).sort();
    var out = [];
    for (var k = 0; k < keys.length; k++) {
      out.push(JSON.stringify(keys[k]) + ':' + stableStringify(value[keys[k]]));
    }
    return '{' + out.join(',') + '}';
  }
  function hashSaveData(data) {
    try { return hashCode(stableStringify(data)); } catch (e) { return ''; }
  }
  function parseSave(raw) {
    if (!raw) return null;
    try {
      var data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : null;
    } catch (e) { return null; }
  }
  function hashSaveRaw(raw) {
    var data = parseSave(raw);
    return data ? hashSaveData(data) : '';
  }
  function readMeta() {
    var meta = readJSON(META_KEY, null);
    if (!meta || meta.game !== GAME) {
      return { game: GAME, ownerId: '', ownerName: '', lastSyncedHash: '', dirty: false };
    }
    return meta;
  }
  function writeMeta(meta) {
    writeJSON(META_KEY, {
      game: GAME,
      ownerId: meta.ownerId || '',
      ownerName: meta.ownerName || '',
      lastSyncedHash: meta.lastSyncedHash || '',
      dirty: !!meta.dirty
    });
  }

  async function api(path, options) {
    options = options || {};
    var headers = { 'Accept': 'application/json', 'X-THTH-Client': 'web' };
    var token = state.token || getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    var body;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timeout = setTimeout(function () {
      if (controller) try { controller.abort(); } catch (e) {}
    }, options.timeout || 8000);
    try {
      var res = await fetch(API_BASE + path, {
        method: options.method || 'GET',
        headers: headers,
        body: body,
        credentials: 'include',
        cache: 'no-store',
        keepalive: !!options.keepalive,
        signal: controller ? controller.signal : undefined
      });
      var data = null;
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) {
        var err = new Error(data && data.error ? data.error : '请求失败（' + res.status + '）');
        err.status = res.status;
        err.code = data && data.code ? data.code : '';
        throw err;
      }
      return data || {};
    } catch (e) {
      if (e && e.name === 'AbortError') {
        var timeoutErr = new Error('连接超时，请检查网络');
        timeoutErr.network = true;
        throw timeoutErr;
      }
      if (e && !e.status) {
        e.network = true;
        if (!e.message || e.message === 'Failed to fetch' || e.message === 'Load failed') {
          e.message = '无法连接账号服务器，请检查网络';
        }
      }
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }

  function setLocalSession(token, user) {
    state.token = token || '';
    state.user = user || null;
    state.offline = false;
    state.lastError = '';
    if (token) storageSet(TOKEN_KEY, token);
    cacheUser(user);
  }

  function writeServerSaveToLocal(data) {
    storageSet(SAVE_KEY, JSON.stringify(data));
    writeMeta({
      game: GAME,
      ownerId: state.user.id,
      ownerName: state.user.name,
      lastSyncedHash: hashSaveData(data),
      dirty: false
    });
  }

  function clearLocalGameSaveForAccount() {
    storageDel(SAVE_KEY);
    writeMeta({
      game: GAME,
      ownerId: state.user.id,
      ownerName: state.user.name,
      lastSyncedHash: '',
      dirty: false
    });
  }

  async function pushCurrentLocal(raw, data, hash) {
    await api('/api/save/' + GAME, {
      method: 'PUT',
      body: { data: data },
      timeout: 8000
    });
    var nowRaw = storageGet(SAVE_KEY) || '';
    var nowHash = hashSaveRaw(nowRaw);
    var meta = readMeta();
    meta.game = GAME;
    meta.ownerId = state.user.id;
    meta.ownerName = state.user.name;
    meta.lastSyncedHash = hash;
    meta.dirty = !!nowHash && nowHash !== hash;
    writeMeta(meta);
    if (meta.dirty) schedulePush(1000);
    return true;
  }

  /* 登录/启动时比对本机与云端存档。
   * 返回：'pull'（云端覆盖本机）、'push'（本机上传云端）、'clear'（清掉上一个账号的本机缓存）或 'none'。
   */
  async function reconcile(mode) {
    if (!state.user) return 'none';
    var response = await api('/api/save/' + GAME, { timeout: 6000 });
    var server = response.save || null;
    var raw = storageGet(SAVE_KEY) || '';
    var localData = parseSave(raw);
    var localHash = localData ? hashSaveData(localData) : '';
    var meta = readMeta();

    if (!localData) {
      if (server) {
        writeServerSaveToLocal(server.data);
        return 'pull';
      }
      writeMeta({ game: GAME, ownerId: state.user.id, ownerName: state.user.name, lastSyncedHash: '', dirty: false });
      return 'none';
    }

    // 本机存档属于另一个账号：不迁移，云端有就用云端，没有就清空。
    if (meta.ownerId && meta.ownerId !== state.user.id) {
      if (server) {
        writeServerSaveToLocal(server.data);
        return 'pull';
      }
      clearLocalGameSaveForAccount();
      return 'clear';
    }

    if (meta.ownerId === state.user.id) {
      if (server) {
        var serverHash = hashSaveData(server.data);
        var localDirty = !!meta.dirty || (!!meta.lastSyncedHash && localHash !== meta.lastSyncedHash);
        if (localDirty) {
          await pushCurrentLocal(raw, localData, localHash);
          return 'push';
        }
        if (localHash !== serverHash) {
          writeServerSaveToLocal(server.data);
          return 'pull';
        }
        writeMeta({
          game: GAME,
          ownerId: state.user.id,
          ownerName: state.user.name,
          lastSyncedHash: localHash,
          dirty: false
        });
        return 'none';
      }
      await pushCurrentLocal(raw, localData, localHash);
      return 'push';
    }

    // 本机是无主游客进度：账号没有云端存档时迁移过去，否则以云端为准。
    if (server) {
      writeServerSaveToLocal(server.data);
      return 'pull';
    }
    await pushCurrentLocal(raw, localData, localHash);
    return 'push';
  }

  async function boot() {
    try {
      var token = getToken();
      state.token = token;
      if (!token) {
        state.booted = true;
        return;
      }
      var cached = readJSON(USER_KEY, null);
      if (cached && cached.id) state.user = cached;
      try {
        var me = await api('/api/me', { timeout: 4000 });
        state.user = me.user;
        cacheUser(me.user);
        var cookieToken = readCookie(COOKIE_NAME);
        if (cookieToken) storageSet(TOKEN_KEY, cookieToken);
        await reconcile('boot');
        state.offline = false;
        state.lastError = '';
      } catch (e) {
        if (e && e.status === 401) {
          clearLocalSession();
          state.token = '';
          state.user = null;
          expireCookie();
          state.lastError = '登录状态已过期，请重新登录';
        } else {
          state.offline = true;
          state.lastError = (e && e.message) || '无法连接账号服务器';
        }
      }
    } catch (e) {
      state.offline = true;
      state.lastError = (e && e.message) || '无法连接账号服务器';
    } finally {
      state.booted = true;
      updateAccountUI();
      if (bootResolve) {
        var r = bootResolve;
        bootResolve = null;
        r();
      }
    }
  }

  function schedulePush(delay) {
    if (!state.user) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      pushNow();
    }, typeof delay === 'number' ? delay : PUSH_DELAY);
  }

  async function pushNow(options) {
    options = options || {};
    if (!state.user) return false;
    if (pushing) { pushAgain = true; return false; }
    var raw = storageGet(SAVE_KEY) || '';
    var data = parseSave(raw);
    if (!data) return false;
    var hash = hashSaveData(data);
    var meta = readMeta();
    if (meta.ownerId && meta.ownerId !== state.user.id) return false;
    if (!meta.dirty && hash === meta.lastSyncedHash) return true;

    pushing = true;
    state.syncing = true;
    updateAccountUI();
    var uploadedHash = hash;
    var ok = false;
    try {
      await api('/api/save/' + GAME, {
        method: 'PUT',
        body: { data: data },
        timeout: 8000,
        keepalive: !!options.keepalive
      });
      var nowRaw = storageGet(SAVE_KEY) || '';
      var nowHash = hashSaveRaw(nowRaw);
      meta = readMeta();
      meta.game = GAME;
      meta.ownerId = state.user.id;
      meta.ownerName = state.user.name;
      meta.lastSyncedHash = uploadedHash;
      meta.dirty = !!nowHash && nowHash !== uploadedHash;
      writeMeta(meta);
      state.offline = false;
      state.lastError = '';
      if (meta.dirty) pushAgain = true;
      ok = true;
    } catch (e) {
      if (e && e.status === 401) {
        clearLocalSession();
        state.token = '';
        state.user = null;
        state.lastError = '登录已过期，请在账号里重新登录';
        meta = readMeta();
        meta.dirty = true;
        writeMeta(meta);
        expireCookie();
      } else {
        state.offline = true;
        state.lastError = (e && e.message) || '同步失败';
        meta = readMeta();
        meta.dirty = true;
        writeMeta(meta);
      }
    } finally {
      pushing = false;
      state.syncing = false;
      updateAccountUI();
      if (pushAgain) {
        pushAgain = false;
        schedulePush(1200);
      }
    }
    return ok;
  }

  async function flushSave() {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    if (!state.user) return false;
    if (pushing) { pushAgain = true; return false; }
    return pushNow();
  }

  function notifySave() {
    if (!state.user) return;
    var raw = storageGet(SAVE_KEY) || '';
    var data = parseSave(raw);
    if (!data) return;
    var meta = readMeta();
    if (meta.ownerId && meta.ownerId !== state.user.id) return;
    var hash = hashSaveData(data);
    meta.game = GAME;
    meta.ownerId = state.user.id;
    meta.ownerName = state.user.name;
    meta.dirty = hash !== meta.lastSyncedHash;
    writeMeta(meta);
    if (meta.dirty) schedulePush();
    updateAccountUI(true);
  }

  /* ---------------- 账号界面 ---------------- */

  function el(id) { return document.getElementById(id); }
  function truncate(text, length) {
    text = String(text || '');
    return text.length > length ? text.slice(0, length - 1) + '…' : text;
  }
  function accountButtonState() {
    if (!state.user) return state.lastError ? 'error' : 'guest';
    if (state.syncing) return 'syncing';
    if (state.offline || state.lastError) return 'error';
    var meta = readMeta();
    return meta.dirty ? 'syncing' : 'online';
  }
  function updateAccountUI(statusOnly) {
    var buttons = document.querySelectorAll('#btnAccount, [data-thth-account]');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      var label = btn.querySelector('[data-thth-account-label]');
      var text = state.user ? truncate(state.user.name, 9) : '登录';
      if (label) label.textContent = text; else btn.textContent = text;
      var meta = readMeta();
      var title = state.user
        ? ('已登录：' + state.user.name + (state.lastError ? ' · ' + state.lastError : (meta.dirty ? ' · 等待同步' : ' · 云端已同步')))
        : (state.lastError ? state.lastError + ' · 点击登录' : '登录 / 注册账号，云同步进度');
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.setAttribute('data-thth-state', accountButtonState());
    }
    if (!statusOnly) renderAccountUI();
    else renderAccountStatus();
  }
  function renderAccountStatus() {
    if (!ui || !ui.accountStatus) return;
    if (!state.user) return;
    var meta = readMeta();
    var text = '';
    if (state.syncing) text = '正在同步云端进度…';
    else if (state.lastError) text = state.lastError;
    else if (state.offline) text = '当前离线，进度会在联网后自动同步。';
    else if (meta.dirty) text = '本机有修改，等待上传…';
    else text = '云端进度已同步。';
    ui.accountStatus.textContent = text;
    ui.accountStatus.setAttribute('data-thth-kind', state.lastError || state.offline ? 'error' : (state.syncing || meta.dirty ? 'pending' : 'ok'));
  }
  function showAuthError(message) {
    if (!ui || !ui.error) return;
    if (!message) {
      ui.error.hidden = true;
      ui.error.textContent = '';
      return;
    }
    ui.error.textContent = message;
    ui.error.hidden = false;
  }
  function setUIMode(mode) {
    uiMode = mode === 'register' ? 'register' : 'login';
    if (!ui) return;
    var tabs = ui.tabs ? ui.tabs.querySelectorAll('[data-thth-mode]') : [];
    for (var i = 0; i < tabs.length; i++) {
      var active = tabs[i].getAttribute('data-thth-mode') === uiMode;
      tabs[i].classList.toggle('is-active', active);
      tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }
    ui.confirmRow.hidden = uiMode !== 'register';
    ui.title.textContent = uiMode === 'register' ? '注册账号' : '登录账号';
    ui.sub.textContent = uiMode === 'register'
      ? '只需要一个名字和密码。注册后会自动登录，游戏进度会保存到云端。'
      : '只需要名字和密码。同一账号可以在《潮汐》和《湖心垂钓》里使用。';
    ui.submit.textContent = uiMode === 'register' ? '注册并登录' : '登录';
    ui.password.autocomplete = uiMode === 'register' ? 'new-password' : 'current-password';
    ui.password2.autocomplete = 'new-password';
    ui.note.textContent = uiMode === 'register'
      ? '本机当前进度会在注册成功后上传；如果名字已被使用会自动提示。'
      : '登录后会自动比对云端进度：账号没有存档时上传本机进度，已有存档时以云端为准。';
    showAuthError('');
  }
  function renderAccountUI() {
    if (!ui) return;
    var hasUser = !!state.user;
    if (ui.tabs) ui.tabs.hidden = hasUser;
    if (ui.form) ui.form.hidden = hasUser;
    if (ui.note) ui.note.hidden = hasUser;
    if (ui.account) ui.account.hidden = !hasUser;
    if (hasUser) {
      ui.userName.textContent = state.user.name || '—';
      ui.avatar.textContent = String(state.user.name || '?').slice(0, 1).toUpperCase();
      renderAccountStatus();
    } else {
      setUIMode(uiMode);
      if (state.lastError) showAuthError(state.lastError);
    }
    if (state.busy) {
      ui.submit.disabled = true;
      ui.logout.disabled = true;
      if (uiMode === 'register') ui.submit.textContent = '注册中…';
      else ui.submit.textContent = '登录中…';
    } else {
      ui.submit.disabled = false;
      ui.logout.disabled = false;
      ui.submit.textContent = uiMode === 'register' ? '注册并登录' : '登录';
    }
  }
  function openAccount() {
    if (!ui) return;
    if (!state.user) showAuthError(state.lastError || '');
    renderAccountUI();
    if (ui.overlay) ui.overlay.hidden = false;
    document.documentElement.classList.add('thth-auth-lock');
    setTimeout(function () {
      if (!ui) return;
      if (state.user) {
        try { ui.logout.focus(); } catch (e) {}
      } else {
        try { ui.name.focus(); } catch (e) {}
      }
    }, 30);
  }
  function closeAccount() {
    if (!ui || !ui.overlay) return;
    ui.overlay.hidden = true;
    document.documentElement.classList.remove('thth-auth-lock');
    if (ui.password) ui.password.value = '';
    if (ui.password2) ui.password2.value = '';
    showAuthError('');
  }
  function clearInputs() {
    if (!ui) return;
    ui.name.value = '';
    ui.password.value = '';
    ui.password2.value = '';
    showAuthError('');
  }
  function setBusy(value) {
    state.busy = !!value;
    if (!ui) return;
    ui.submit.disabled = !!value;
    ui.logout.disabled = !!value;
    if (value) {
      ui.submit.textContent = uiMode === 'register' ? '注册中…' : '登录中…';
    } else {
      ui.submit.textContent = uiMode === 'register' ? '注册并登录' : '登录';
    }
  }
  async function submitAuth(event) {
    if (event) event.preventDefault();
    if (!ui || state.busy) return;
    var name = ui.name.value.trim();
    var password = ui.password.value;
    if (!name) {
      showAuthError('请输入名字');
      ui.name.focus();
      return;
    }
    if (name.length < 2 || name.length > 20) {
      showAuthError('名字需为 2–20 个字符');
      ui.name.focus();
      return;
    }
    if (!password) {
      showAuthError('请输入密码');
      ui.password.focus();
      return;
    }
    if (uiMode === 'register' && (password.length < 6 || password.length > 128)) {
      showAuthError('密码长度需为 6–128 位');
      ui.password.focus();
      return;
    }
    if (uiMode === 'register' && ui.password.value !== ui.password2.value) {
      showAuthError('两次输入的密码不一致');
      ui.password2.focus();
      return;
    }
    showAuthError('');
    setBusy(true);
    var data;
    try {
      data = await api(uiMode === 'register' ? '/api/register' : '/api/login', {
        method: 'POST',
        body: { name: name, password: password },
        timeout: 12000
      });
    } catch (e) {
      setBusy(false);
      showAuthError((e && e.message) || '登录失败，请稍后再试');
      return;
    }
    setLocalSession(data.token, data.user);
    clearInputs();
    state.syncing = true;
    renderAccountUI();
    var action = 'none';
    try {
      action = await reconcile('login');
    } catch (e) {
      state.offline = true;
      state.lastError = '已登录，但存档同步失败：' + ((e && e.message) || '网络错误');
      state.syncing = false;
      setBusy(false);
      updateAccountUI();
      return;
    }
    state.syncing = false;
    setBusy(false);
    updateAccountUI();
    if (action === 'pull' || action === 'clear') {
      closeAccount();
      window.location.reload();
      return;
    }
    renderAccountUI();
  }
  async function logoutAccount() {
    if (!ui || state.busy) return;
    setBusy(true);
    try {
      try { await flushSave(); } catch (e) {}
      await api('/api/logout', { method: 'POST', body: {}, timeout: 8000 });
      clearLocalSession();
      storageDel(SAVE_KEY);
      storageDel(META_KEY);
      state.user = null;
      state.token = '';
      state.offline = false;
      state.lastError = '';
      state.busy = false;
      expireCookie();
      closeAccount();
      window.location.reload();
    } catch (e) {
      setBusy(false);
      state.lastError = (e && e.message) || '退出登录失败，请稍后再试';
      renderAccountUI();
    }
  }
  function initUI() {
    if (ui) return;
    var body = document.body;
    if (!body) return;
    ui = {
      overlay: el('ththAuthModal'),
      tabs: el('ththAuthTabs'),
      form: el('ththAuthForm'),
      title: el('ththAuthTitle'),
      sub: el('ththAuthSub'),
      name: el('ththAuthName'),
      password: el('ththAuthPassword'),
      password2: el('ththAuthPassword2'),
      confirmRow: el('ththAuthConfirmRow'),
      error: el('ththAuthError'),
      submit: el('ththAuthSubmit'),
      note: el('ththAuthNote'),
      account: el('ththAuthAccount'),
      userName: el('ththAuthUserName'),
      avatar: el('ththAuthAvatar'),
      accountStatus: el('ththAuthStatus'),
      logout: el('ththAuthLogout')
    };
    if (!ui.overlay) {
      var wrap = document.createElement('div');
      wrap.className = 'thth-auth-overlay thth-auth-' + THEME;
      wrap.id = 'ththAuthModal';
      wrap.hidden = true;
      wrap.innerHTML =
        '<section class="thth-auth-card" role="dialog" aria-modal="true" aria-labelledby="ththAuthTitle">' +
          '<button class="thth-auth-close" type="button" aria-label="关闭账号窗口">×</button>' +
          '<div class="thth-auth-head">' +
            '<span class="thth-auth-eyebrow">TIDE × FISHING · 账号</span>' +
            '<h2 class="thth-auth-title" id="ththAuthTitle">登录账号</h2>' +
            '<p class="thth-auth-sub" id="ththAuthSub"></p>' +
          '</div>' +
          '<div class="thth-auth-tabs" id="ththAuthTabs" role="tablist" aria-label="登录或注册">' +
            '<button type="button" data-thth-mode="login" role="tab" aria-selected="true">登录</button>' +
            '<button type="button" data-thth-mode="register" role="tab" aria-selected="false">注册</button>' +
          '</div>' +
          '<form class="thth-auth-form" id="ththAuthForm" novalidate>' +
            '<label class="thth-auth-field"><span>名字</span><input id="ththAuthName" name="username" type="text" maxlength="20" autocomplete="username" spellcheck="false" placeholder="2–20 个字符"></label>' +
            '<label class="thth-auth-field"><span>密码</span><input id="ththAuthPassword" name="password" type="password" maxlength="128" autocomplete="current-password" placeholder="至少 6 位"></label>' +
            '<label class="thth-auth-field" id="ththAuthConfirmRow" hidden><span>确认密码</span><input id="ththAuthPassword2" name="password2" type="password" maxlength="128" autocomplete="new-password" placeholder="再输入一次密码"></label>' +
            '<div class="thth-auth-error" id="ththAuthError" role="alert" hidden></div>' +
            '<button class="thth-auth-submit" type="submit" id="ththAuthSubmit">登录</button>' +
          '</form>' +
          '<p class="thth-auth-note" id="ththAuthNote"></p>' +
          '<div class="thth-auth-account" id="ththAuthAccount" hidden>' +
            '<div class="thth-auth-avatar" id="ththAuthAvatar">潮</div>' +
            '<div class="thth-auth-username" id="ththAuthUserName">—</div>' +
            '<div class="thth-auth-status" id="ththAuthStatus">—</div>' +
            '<div class="thth-auth-account-actions"><button type="button" class="thth-auth-submit" id="ththAuthLogout">退出登录</button></div>' +
            '<p class="thth-auth-note" id="ththAuthAccountNote">同一账号可用于《潮汐》和《湖心垂钓》，各游戏进度分别保存在云端。</p>' +
          '</div>' +
        '</section>';
      body.appendChild(wrap);
      ui.overlay = el('ththAuthModal');
      ui.tabs = el('ththAuthTabs');
      ui.form = el('ththAuthForm');
      ui.title = el('ththAuthTitle');
      ui.sub = el('ththAuthSub');
      ui.name = el('ththAuthName');
      ui.password = el('ththAuthPassword');
      ui.password2 = el('ththAuthPassword2');
      ui.confirmRow = el('ththAuthConfirmRow');
      ui.error = el('ththAuthError');
      ui.submit = el('ththAuthSubmit');
      ui.note = el('ththAuthNote');
      ui.account = el('ththAuthAccount');
      ui.userName = el('ththAuthUserName');
      ui.avatar = el('ththAuthAvatar');
      ui.accountStatus = el('ththAuthStatus');
      ui.logout = el('ththAuthLogout');
    }
    if (!ui.overlay) return;

    var accountButtons = document.querySelectorAll('#btnAccount, [data-thth-account]');
    for (var i = 0; i < accountButtons.length; i++) {
      accountButtons[i].addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        openAccount();
      });
    }
    if (ui.form) ui.form.addEventListener('submit', submitAuth);
    if (ui.logout) ui.logout.addEventListener('click', logoutAccount);
    if (ui.tabs) {
      ui.tabs.addEventListener('click', function (e) {
        var target = e.target && e.target.closest ? e.target.closest('[data-thth-mode]') : null;
        if (!target) return;
        setUIMode(target.getAttribute('data-thth-mode'));
        if (ui.name) {
          try { ui.name.focus(); } catch (err) {}
        }
      });
    }
    var closeBtn = ui.overlay.querySelector('.thth-auth-close');
    if (closeBtn) closeBtn.addEventListener('click', closeAccount);
    ui.overlay.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    ui.overlay.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    ui.overlay.addEventListener('click', function (e) {
      e.stopPropagation();
      if (e.target === ui.overlay) closeAccount();
    });
    ui.overlay.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAccount();
      }
    });
    ui.overlay.addEventListener('keyup', function (e) { e.stopPropagation(); });
    if (ui.name) ui.name.addEventListener('keydown', function (e) { e.stopPropagation(); });
    if (ui.password) ui.password.addEventListener('keydown', function (e) { e.stopPropagation(); });
    if (ui.password2) ui.password2.addEventListener('keydown', function (e) { e.stopPropagation(); });

    setUIMode('login');
    renderAccountUI();
    updateAccountUI();
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && ui && ui.overlay && !ui.overlay.hidden) closeAccount();
    });
  }

  window.addEventListener('online', function () {
    if (state.user) schedulePush(400);
  });
  window.addEventListener('pagehide', function () {
    if (!state.user) return;
    try {
      if (pushTimer) {
        clearTimeout(pushTimer);
        pushTimer = null;
      }
      var raw = storageGet(SAVE_KEY) || '';
      var data = parseSave(raw);
      if (!data) return;
      var meta = readMeta();
      if (meta.ownerId && meta.ownerId !== state.user.id) return;
      var hash = hashSaveData(data);
      if (!meta.dirty && hash === meta.lastSyncedHash) return;
      api('/api/save/' + GAME, {
        method: 'PUT',
        body: { data: data },
        timeout: 4000,
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  });

  window.THTH_AUTH = {
    game: GAME,
    apiBase: API_BASE,
    notifySave: notifySave,
    flush: flushSave,
    open: openAccount,
    getState: function () { return { user: state.user, offline: state.offline, syncing: state.syncing }; }
  };

  window.THTH_AUTH_BOOT = new Promise(function (resolve) { bootResolve = resolve; });

  function start() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', start);
      return;
    }
    initUI();
    boot();
  }
  if (document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start);
  }
})();
