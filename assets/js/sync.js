((Dayflow) => {
  'use strict';

  const { state, refreshStoredEvents, clearUndoHistory, uniqueEvents, validEvent, saveEvents } = Dayflow.store;
  const { isNativeApp, el, nativeBridge } = Dayflow.dom;
  const { renderAll } = Dayflow.render;
  const { closeDialog, openDialog } = Dayflow.editor;
  const { pad2, lunarLabel } = Dayflow.date;

  const SYNC_KEY = 'dayflow.sync.v1';

  function loadSyncState() {
    const defaults = {
      serverUrl: '',
      token: '',
      user: null,
      revision: null,
      ackMutation: null,
      lastSyncAt: 0,
      autoSync: true
    };
    try {
      const parsed = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
      if (!parsed || typeof parsed !== 'object') return defaults;
      return {
        serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
        token: typeof parsed.token === 'string' ? parsed.token : '',
        user: parsed.user && typeof parsed.user === 'object' ? parsed.user : null,
        revision: Number.isInteger(parsed.revision) ? parsed.revision : null,
        ackMutation: typeof parsed.ackMutation === 'string' ? parsed.ackMutation : null,
        lastSyncAt: Number.isFinite(Number(parsed.lastSyncAt)) ? Number(parsed.lastSyncAt) : 0,
        autoSync: parsed.autoSync !== false
      };
    } catch (_) {
      return defaults;
    }
  }

  const syncState = loadSyncState();
  let syncDirty = state.eventMutation !== syncState.ackMutation;
  let localMutationSeq = 0;
  let syncInFlight = false;
  let syncConflict = null;
  let syncConflictReason = 'changed';
  let syncMode = 'login';
  let syncAuthBusy = false;
  let syncAutoTimer = null;
  let syncError = '';
  let syncFormMessage = '';

  class SyncRequestError extends Error {
    constructor(code, message, status = 0, payload = null) {
      super(message);
      this.code = code;
      this.status = status;
      this.payload = payload;
    }
  }

  function isPrivateSyncHost(host) {
    if (['localhost', '[::1]'].includes(host)) return true;
    if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(host)) return false;
    const [first, second] = host.split('.').map(Number);
    return first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168);
  }

  function normalizeServerUrl(value) {
    let text = String(value || '').trim();
    if (!text) return '';
    try {
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
        if (text.startsWith('//')) return '';
        const candidate = new URL(`https://${text}`);
        text = `${isPrivateSyncHost(candidate.hostname) ? 'http' : 'https'}://${text}`;
      }
      const url = new URL(text);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return '';
      return url.origin;
    } catch (_) { return ''; }
  }

  function defaultSyncServerUrl() {
    if (isNativeApp && window.location.hostname === 'appassets.local') return '';
    return ['http:', 'https:'].includes(window.location.protocol) ? window.location.origin : '';
  }

  function currentSyncServer() {
    return normalizeServerUrl(syncState.serverUrl || defaultSyncServerUrl());
  }

  function isSyncLoggedIn() {
    return Boolean(syncState.token && syncState.user && currentSyncServer());
  }

  function saveSyncState() {
    try {
      localStorage.setItem(SYNC_KEY, JSON.stringify({
        serverUrl: syncState.serverUrl,
        token: syncState.token,
        user: syncState.user,
        revision: syncState.revision,
        ackMutation: syncState.ackMutation,
        lastSyncAt: syncState.lastSyncAt,
        autoSync: syncState.autoSync
      }));
    } catch (_) {
      Dayflow.main.showToast('无法保存登录状态');
    }
  }

  function setSyncDirty(value) {
    syncDirty = value;
    if (!value) syncState.ackMutation = state.eventMutation;
    updateSyncUI();
  }

  function markSyncDirty() {
    localMutationSeq += 1;
    setSyncDirty(true);
    scheduleAutoSync();
  }

  function observeStoredEvents() {
    const previous = state.eventMutation;
    if (!refreshStoredEvents()) return;
    if (state.eventMutation !== previous) localMutationSeq += 1;
    syncDirty = state.eventMutation !== syncState.ackMutation;
    clearUndoHistory();
    renderAll();
    updateSyncUI();
  }

  function handleSyncStorageChange() {
    const previousToken = syncState.token;
    Object.assign(syncState, loadSyncState());
    if (previousToken !== syncState.token) {
      syncConflict = null;
      syncError = '';
      closeDialog(el.syncConflictDialog);
    }
    observeStoredEvents();
    syncDirty = state.eventMutation !== syncState.ackMutation;
    if (syncDirty) scheduleAutoSync();
    updateSyncUI();
  }

  function formatSyncTime(timestamp) {
    if (!timestamp) return '尚未同步';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '尚未同步';
    const now = new Date();
    const sameDate = date.getFullYear() === now.getFullYear()
      && date.getMonth() === now.getMonth()
      && date.getDate() === now.getDate();
    const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    return sameDate
      ? `今天（${lunarLabel(date, 'short')}） ${time}`
      : `${date.getMonth() + 1}月${date.getDate()}日（${lunarLabel(date, 'short')}） ${time}`;
  }

  function syncUiState() {
    if (syncInFlight) return 'syncing';
    if (syncConflict) return 'conflict';
    if (isSyncLoggedIn() && syncError) return 'error';
    if (isSyncLoggedIn() && syncDirty) return 'pending';
    if (isSyncLoggedIn()) return 'synced';
    return 'off';
  }

  function syncStateLabel(state) {
    return {
      syncing: '同步中',
      conflict: '有冲突',
      error: '连接失败',
      pending: '有更改',
      synced: '已同步',
      off: '未登录'
    }[state] || '未登录';
  }

  function updateSyncUI() {
    const stateName = syncUiState();
    if (el.syncBtn) {
      el.syncBtn.dataset.syncState = stateName;
      el.syncBtn.title = stateName === 'off' ? '账户与同步' : `账户与同步 · ${syncStateLabel(stateName)}`;
    }
    const indicator = el.syncBtn && el.syncBtn.querySelector('[data-sync-conflict]');
    if (indicator) indicator.hidden = !syncConflict;
    if (el.conflictNotice) el.conflictNotice.hidden = !syncConflict;
    if (el.settingsSyncTitle) {
      if (isSyncLoggedIn()) {
        el.settingsSyncTitle.textContent = `已登录 · ${syncState.user.name || syncState.user.email}`;
      } else {
        el.settingsSyncTitle.textContent = '登录账户';
      }
    }
    if (el.settingsSyncSub) {
      if (isSyncLoggedIn()) {
        const detail = syncInFlight
          ? '正在同步…'
          : syncConflict
            ? '云端与本机都有修改，等待处理'
            : syncError
              ? `同步失败：${syncError}`
              : syncDirty
                ? '本机有未同步的更改'
                : `${syncState.user.email} · ${formatSyncTime(syncState.lastSyncAt)}`;
        el.settingsSyncSub.textContent = detail;
      } else {
        el.settingsSyncSub.textContent = '在手机与电脑之间同步日程';
      }
    }
    const localNote = document.querySelector('.local-note');
    if (localNote) {
      const dot = localNote.querySelector('.status-dot');
      localNote.textContent = '';
      if (dot) localNote.appendChild(dot);
      localNote.appendChild(document.createTextNode(
        isSyncLoggedIn() ? ' 自托管同步已登录 · 离线可用' : ' 数据仅保存在本机 · 离线可用'
      ));
    }
    if (el.syncDialog && el.syncDialog.open) renderSyncDialog();
  }

  function renderSyncDialog() {
    if (!el.syncDialog) return;
    const loggedIn = isSyncLoggedIn();
    el.syncLoggedOut.hidden = loggedIn;
    el.syncLoggedIn.hidden = !loggedIn;
    el.syncFormError.textContent = syncFormMessage;
    el.syncFormError.hidden = !syncFormMessage;

    if (!loggedIn) {
      if (!el.syncServerUrl.value) {
        el.syncServerUrl.value = syncState.serverUrl || defaultSyncServerUrl();
      }
      const registering = syncMode === 'register';
      el.syncNameField.hidden = !registering;
      el.syncModeToggle.textContent = registering ? '已有账户？登录' : '还没有账户？注册';
      el.syncSubmitBtn.textContent = syncAuthBusy ? '连接中…' : registering ? '注册并同步' : '登录并同步';
      el.syncSubmitBtn.disabled = syncAuthBusy;
      el.syncTestBtn.disabled = syncAuthBusy;
      el.syncTestBtn.textContent = syncAuthBusy ? '请稍候…' : '测试连接';
      el.syncServerHelp.textContent = isNativeApp
        ? '手机与电脑连接同一 Wi-Fi，填写电脑局域网地址；USB 调试可先执行 adb reverse tcp:8787 tcp:8787，再填 http://127.0.0.1:8787。'
        : '填写运行 sync-server 的电脑地址，例如 http://192.168.1.10:8787。';
      return;
    }

    const user = syncState.user;
    const displayName = user.name || user.email || 'Dayflow User';
    el.syncAvatar.textContent = (Array.from(String(displayName).trim())[0] || '时').toUpperCase();
    el.syncUserName.textContent = displayName;
    el.syncUserEmail.textContent = user.email || '';
    el.syncServerLabel.textContent = currentSyncServer() || '未设置';
    el.syncLastLabel.textContent = formatSyncTime(syncState.lastSyncAt);
    el.syncAutoToggle.checked = Boolean(syncState.autoSync);

    const stateName = syncUiState();
    el.syncStateBadge.dataset.state = stateName;
    el.syncStateBadge.textContent = syncStateLabel(stateName);

    let statusText = '已登录，可以开始同步。';
    let statusKind = '';
    if (syncInFlight) {
      statusText = '正在与云端同步…';
    } else if (syncConflict) {
      statusText = '云端和本机都有新的修改，请选择保留哪一边。';
      statusKind = 'error';
    } else if (syncError) {
      statusText = `同步失败：${syncError}`;
      statusKind = 'error';
    } else if (syncDirty) {
      statusText = '本机有未同步的更改。';
    } else if (syncState.lastSyncAt) {
      statusText = `已同步 · ${formatSyncTime(syncState.lastSyncAt)}`;
      statusKind = 'success';
    }
    el.syncStatusText.textContent = statusText;
    el.syncStatusText.dataset.kind = statusKind;
    el.syncNowBtn.disabled = syncInFlight;
    const nowLabel = el.syncNowBtn.querySelector('span');
    if (nowLabel) nowLabel.textContent = syncInFlight ? '同步中…' : '立即同步';
    el.syncLogoutBtn.disabled = syncInFlight;
  }

  function setSyncFormError(message) {
    syncFormMessage = message || '';
    if (el.syncFormError) {
      el.syncFormError.textContent = syncFormMessage;
      el.syncFormError.hidden = !syncFormMessage;
    }
  }

  function openSyncDialog() {
    if (syncConflict) {
      openSyncConflict(syncConflict, syncConflictReason);
      return;
    }
    if (!isSyncLoggedIn()) {
      if (!el.syncServerUrl.value) {
        el.syncServerUrl.value = syncState.serverUrl || defaultSyncServerUrl();
      }
      syncMode = 'login';
      syncFormMessage = '';
    }
    setSyncFormError('');
    renderSyncDialog();
    openDialog(el.syncDialog);
    updateSyncUI();
  }

  const nativeRequests = new Map();
  let nativeRequestId = 0;

  function requestNativeSync(url, method, token, body) {
    return new Promise((resolve, reject) => {
      const id = ++nativeRequestId;
      const timeout = setTimeout(() => {
        nativeRequests.delete(id);
        reject(new Error('Native sync timed out'));
      }, 18000);
      nativeRequests.set(id, (status, text) => {
        clearTimeout(timeout);
        if (status) resolve({ status, text });
        else reject(new Error('Native sync failed'));
      });
      let accepted = false;
      try { accepted = nativeBridge.fetchLocalSync(id, url, method, token, body); } catch (_) { /* rejected */ }
      if (!accepted) {
        clearTimeout(timeout);
        nativeRequests.delete(id);
        reject(new Error('Native sync rejected'));
      }
    });
  }

  async function syncRequest(path, options = {}) {
    const { method = 'GET', body = null, auth = true, base = null } = options;
    const server = normalizeServerUrl(base || currentSyncServer());
    if (!server) throw new SyncRequestError('missing_server', '请填写同步服务器地址');
    const token = auth ? syncState.token : '';
    const payload = body === null ? (method === 'POST' ? '{}' : null) : JSON.stringify(body);
    let result;
    try {
      if (isNativeApp && server.startsWith('http:')) {
        result = await requestNativeSync(`${server}${path}`, method, token, payload);
      } else {
        const headers = { Accept: 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (payload !== null) headers['Content-Type'] = 'application/json';
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch(`${server}${path}`, {
            method, headers, signal: controller.signal, redirect: 'error',
            body: payload === null ? undefined : payload, cache: 'no-store', credentials: 'omit', mode: 'cors'
          });
          result = { status: response.status, text: await response.text() };
        } finally { clearTimeout(timeout); }
      }
    } catch (_) {
      throw new SyncRequestError('network',
        '无法连接同步服务器。请检查地址和网络。Android 明文连接仅支持本机或私有 IPv4 地址。');
    }
    let data;
    try { data = JSON.parse(result.text); } catch (_) { data = null; }
    if (result.status < 200 || result.status >= 300) {
      throw new SyncRequestError(
        (data && data.error) || `http_${result.status}`,
        (data && data.message) || `服务器返回 HTTP ${result.status}`,
        result.status, data
      );
    }
    if (!data) throw new SyncRequestError('invalid_response', '服务器返回了无效数据');
    return data;
  }

  async function testSyncConnection() {
    if (syncAuthBusy) return;
    const server = normalizeServerUrl(el.syncServerUrl.value);
    if (!server) {
      setSyncFormError('请填写有效的同步服务器地址');
      return;
    }
    syncAuthBusy = true;
    setSyncFormError('');
    renderSyncDialog();
    try {
      const data = await syncRequest('/api/health', { auth: false, base: server });
      if (data.service !== 'dayflow-sync') throw new Error('不是 Dayflow 同步服务器');
      Dayflow.main.showToast('连接成功，服务器可用');
      setSyncFormError('');
    } catch (error) {
      setSyncFormError(error.message || '连接失败');
    } finally {
      syncAuthBusy = false;
      renderSyncDialog();
    }
  }

  async function handleSyncAuth() {
    if (syncAuthBusy) return;
    const server = normalizeServerUrl(el.syncServerUrl.value);
    const email = el.syncEmail.value.trim().toLowerCase();
    const password = el.syncPassword.value;
    const name = el.syncName.value.trim();
    if (!server) {
      setSyncFormError('请填写有效的同步服务器地址');
      return;
    }
    if (!email || !password) {
      setSyncFormError('请输入邮箱和密码');
      return;
    }
    if (syncMode === 'register' && password.length < 8) {
      setSyncFormError('密码至少需要 8 个字符');
      return;
    }
    syncAuthBusy = true;
    setSyncFormError('');
    renderSyncDialog();
    try {
      const path = syncMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body = syncMode === 'register'
        ? { email, password, name }
        : { email, password };
      const data = await syncRequest(path, { method: 'POST', auth: false, base: server, body });
      syncState.serverUrl = server;
      syncState.token = data.token;
      syncState.user = data.user;
      syncState.revision = null;
      syncState.lastSyncAt = 0;
      syncState.autoSync = true;
      syncError = '';
      syncConflict = null;
      el.syncPassword.value = '';
      saveSyncState();
      syncAuthBusy = false;
      syncFormMessage = '';
      renderSyncDialog();
      updateSyncUI();
      await syncNow({ interactive: true, afterLogin: true });
    } catch (error) {
      setSyncFormError(error.message || '登录失败');
    } finally {
      syncAuthBusy = false;
      renderSyncDialog();
      updateSyncUI();
    }
  }

  async function pushSyncSnapshot(baseRevision) {
    observeStoredEvents();
    const seqAtStart = localMutationSeq;
    const mutationAtStart = state.eventMutation;
    const token = syncState.token;
    const result = await syncRequest('/api/sync', {
      method: 'PUT', body: { baseRevision, data: { events: state.events } }
    });
    if (token !== syncState.token) return false;
    if (!Number.isInteger(result.revision) || result.revision <= baseRevision) {
      throw new SyncRequestError('invalid_response', '服务器返回的同步版本不正确');
    }
    observeStoredEvents();
    syncState.revision = result.revision;
    syncState.lastSyncAt = Date.now();
    syncError = '';
    if (localMutationSeq === seqAtStart && mutationAtStart === state.eventMutation) setSyncDirty(false);
    saveSyncState();
    return true;
  }

  function applyRemoteSnapshot(remote) {
    if (!remote || !remote.data || !Array.isArray(remote.data.events)) {
      throw new SyncRequestError('invalid_response', '云端数据格式不正确');
    }
    clearUndoHistory();
    state.events = uniqueEvents(remote.data.events.map(validEvent).filter(Boolean));
    saveEvents(true);
    syncState.revision = remote.revision;
    syncState.lastSyncAt = Date.now();
    syncError = '';
    syncConflict = null;
    setSyncDirty(false);
    saveSyncState();
    renderAll();
  }

  function hasRealLocalEvents() {
    return state.events.some((event) => !String(event.id).startsWith('demo-'));
  }

  function openSyncConflict(remote, reason = 'changed') {
    syncConflict = remote;
    syncConflictReason = reason;
    syncError = '';
    clearTimeout(syncAutoTimer);
    el.syncConflictCopy.textContent = reason === 'first-link'
      ? '云端账户里已有日程，本机也有尚未关联账户的日程。请选择保留哪一份，另一份会被覆盖。'
      : '云端和本机自上次同步后都有修改。请选择保留哪一份，另一份会被覆盖。';
    const remoteCount = remote && remote.data && Array.isArray(remote.data.events) ? remote.data.events.length : 0;
    el.syncConflictMeta.textContent =
      `云端：${remoteCount} 条日程 · 版本 ${remote.revision == null ? '—' : remote.revision} · ${formatSyncTime(remote.updatedAt || 0)}\n`
      + `本机：${state.events.length} 条日程 · ${formatSyncTime(Date.now())}`;
    if (el.syncDialog.open) closeDialog(el.syncDialog);
    openDialog(el.syncConflictDialog);
    updateSyncUI();
  }

  function resolveConflictCloud() {
    const remote = syncConflict;
    if (!remote) return;
    closeDialog(el.syncConflictDialog);
    try {
      observeStoredEvents();
      applyRemoteSnapshot(remote);
      Dayflow.main.showToast('已使用云端版本');
    } catch (error) {
      syncError = error.message || '云端数据应用失败';
      updateSyncUI();
    }
  }

  async function resolveConflictLocal() {
    const remote = syncConflict;
    if (!remote || syncInFlight) return;
    closeDialog(el.syncConflictDialog);
    syncConflict = null;
    syncInFlight = true;
    syncError = '';
    updateSyncUI();
    let uploaded = false;
    try {
      uploaded = await pushSyncSnapshot(Number(remote.revision) || 0);
      if (uploaded) Dayflow.main.showToast('已保留本机版本并上传');
    } catch (error) {
      handleSyncFailure(error, true);
    } finally {
      syncInFlight = false;
      updateSyncUI();
      if (uploaded && syncDirty) scheduleAutoSync(true);
    }
  }

  function clearSyncSession(message = '') {
    syncState.token = '';
    syncState.user = null;
    syncState.revision = null;
    syncState.lastSyncAt = 0;
    syncConflict = null;
    syncError = message;
    syncFormMessage = message;
    saveSyncState();
    updateSyncUI();
  }

  function handleSyncFailure(error, interactive = false) {
    if (error.code === 'unauthorized') {
      clearSyncSession('登录已失效，请重新登录');
      if (interactive) {
        openSyncDialog();
        Dayflow.main.showToast('登录已失效，请重新登录');
      }
      return;
    }
    if (error.code === 'revision_conflict' && error.payload && error.payload.current) {
      openSyncConflict(error.payload.current);
      return;
    }
    syncError = error.message || '同步失败';
    updateSyncUI();
    if (interactive) Dayflow.main.showToast(`同步失败：${syncError}`);
  }

  async function syncNow(options = {}) {
    const { interactive = false, auto = false, afterLogin = false } = options;
    if (syncInFlight) return false;
    if (!isSyncLoggedIn()) {
      if (interactive) openSyncDialog();
      return false;
    }
    if (auto && document.querySelector('dialog[open]')) return false;
    if (syncConflict) {
      if (interactive) openSyncConflict(syncConflict, syncConflictReason);
      return false;
    }
    syncInFlight = true;
    syncError = '';
    updateSyncUI();
    const token = syncState.token;
    let uploaded = false;
    try {
      const remote = await syncRequest('/api/sync');
      if (token !== syncState.token) return false;
      if (!Number.isInteger(remote.revision) || remote.revision < 0) {
        throw new SyncRequestError('invalid_response', '服务器返回的同步版本不正确');
      }
      observeStoredEvents();
      if (remote.revision === 0 && (state.events.length || syncDirty)) {
        uploaded = await pushSyncSnapshot(0);
        if (!uploaded) return false;
      } else if (!syncDirty) {
        if (remote.revision !== syncState.revision) {
          if (remote.revision > 0 && syncState.revision === null && hasRealLocalEvents()) {
            openSyncConflict(remote, 'first-link');
            return false;
          }
          applyRemoteSnapshot(remote);
          if (interactive) Dayflow.main.showToast('已获取云端最新日程');
        } else {
          syncState.lastSyncAt = Date.now();
          saveSyncState();
        }
      } else if (syncState.revision === remote.revision) {
        uploaded = await pushSyncSnapshot(remote.revision);
        if (!uploaded) return false;
        if (interactive && !syncDirty) Dayflow.main.showToast('同步完成');
      } else {
        openSyncConflict(remote);
        return false;
      }
      if (afterLogin) Dayflow.main.showToast(syncDirty ? '已登录，仍有更改正在同步' : '已登录，日程已同步');
      return true;
    } catch (error) {
      if (token === syncState.token) handleSyncFailure(error, interactive);
      return false;
    } finally {
      syncInFlight = false;
      updateSyncUI();
      if (uploaded && syncDirty) scheduleAutoSync(true);
    }
  }

  async function logoutSync() {
    if (syncInFlight) return;
    const token = syncState.token;
    if (token) {
      try {
        await syncRequest('/api/auth/logout', { method: 'POST' });
      } catch (_) { /* local logout still works */ }
    }
    syncState.token = '';
    syncState.user = null;
    syncState.revision = null;
    syncState.lastSyncAt = 0;
    syncState.autoSync = true;
    syncConflict = null;
    syncError = '';
    syncFormMessage = '';
    el.syncPassword.value = '';
    saveSyncState();
    updateSyncUI();
    renderSyncDialog();
    Dayflow.main.showToast('已退出登录，本地日程仍保留');
  }

  function scheduleAutoSync(immediate = false) {
    clearTimeout(syncAutoTimer);
    if (!isSyncLoggedIn() || (!immediate && !syncState.autoSync) || syncConflict || syncInFlight) return;
    syncAutoTimer = setTimeout(() => {
      syncNow({ auto: !immediate });
    }, immediate ? 0 : 2200);
  }

  function syncPulse() {
    if (syncState.autoSync && isSyncLoggedIn()) syncNow({ auto: true });
  }

  function setupSync() {
    window.dayflowSyncPulse = syncPulse;
    window.dayflowNativeSyncResult = (id, status, text) => {
      const pending = nativeRequests.get(id);
      nativeRequests.delete(id);
      if (pending) pending(status, text);
    };
    el.conflictNotice.addEventListener('click', () => openSyncDialog());
    el.syncConflictDialog.addEventListener('close', updateSyncUI);
    el.syncBtn.addEventListener('click', openSyncDialog);
    el.settingsSyncBtn.addEventListener('click', () => {
      closeDialog(el.settingsDialog);
      openSyncDialog();
    });
    el.syncClose.addEventListener('click', () => closeDialog(el.syncDialog));
    el.syncDialog.addEventListener('click', (event) => {
      if (event.target === el.syncDialog) closeDialog(el.syncDialog);
    });
    el.syncModeToggle.addEventListener('click', () => {
      syncMode = syncMode === 'register' ? 'login' : 'register';
      setSyncFormError('');
      renderSyncDialog();
    });
    el.syncSubmitBtn.addEventListener('click', handleSyncAuth);
    el.syncTestBtn.addEventListener('click', testSyncConnection);
    [el.syncServerUrl, el.syncEmail, el.syncPassword, el.syncName].forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          handleSyncAuth();
        }
      });
      input.addEventListener('input', () => {
        if (syncFormMessage) setSyncFormError('');
      });
    });
    el.syncNowBtn.addEventListener('click', () => syncNow({ interactive: true }));
    el.syncAutoToggle.addEventListener('change', () => {
      syncState.autoSync = el.syncAutoToggle.checked;
      saveSyncState();
      if (syncState.autoSync) scheduleAutoSync();
      else clearTimeout(syncAutoTimer);
      updateSyncUI();
    });
    el.syncLogoutBtn.addEventListener('click', logoutSync);
    el.conflictLater.addEventListener('click', () => {
      closeDialog(el.syncConflictDialog);
      updateSyncUI();
    });
    el.conflictCloud.addEventListener('click', resolveConflictCloud);
    el.conflictLocal.addEventListener('click', resolveConflictLocal);
  }

  Dayflow.sync = {
    syncNow, syncUiState, defaultSyncServerUrl, normalizeServerUrl, markSyncDirty, SYNC_KEY,
    handleSyncStorageChange, observeStoredEvents, setupSync, updateSyncUI, syncPulse,
  };
})(globalThis.Dayflow);
