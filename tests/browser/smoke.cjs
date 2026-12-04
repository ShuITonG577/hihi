const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const browser = process.env.DAYFLOW_EDGE ||
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
let work;
let edge;
let python;
let cdp;
let cleanupFiles = true;

async function eventually(check, message, milliseconds = 10000) {
  const stop = Date.now() + milliseconds;
  let lastError;
  while (Date.now() < stop) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) { lastError = error; }
    await delay(50);
  }
  throw new Error(message, { cause: lastError });
}

class DevTools {
  constructor(socket) {
    this.ws = socket;
    this.pending = new Map();
    this.next = 0;
    this.exceptions = [];
    this.intercepts = new Map();
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
      } else if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      } else if (message.method === 'Fetch.requestPaused') {
        const respond = this.intercepts.get(message.sessionId);
        if (respond) respond(message.params).catch((error) => this.exceptions.push(error.message));
      }
    });
  }

  static async open(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    return new DevTools(socket);
  }

  command(method, params = {}, sessionId) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('DevTools timeout: ' + method));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async newPage(width, height, mobile = false) {
    const { targetId } = await this.command('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.command('Target.attachToTarget', { targetId, flatten: true });
    const run = (method, params) => this.command(method, params, sessionId);
    await run('Page.enable');
    await run('Runtime.enable');
    await run('Emulation.setDeviceMetricsOverride', { width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 1, mobile });
    await run('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    if (mobile) await run('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await run('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    return {
      sessionId, run, evaluate,
      async navigate(url) {
        const result = await run('Page.navigate', { url });
        if (result.errorText) throw new Error(result.errorText);
        await eventually(() => evaluate('location.href === ' + JSON.stringify(url) +
          ' && document.readyState === "complete" && !!document.querySelector("#headerTitle")?.textContent'),
        'Dayflow did not render: ' + url);
        await evaluate('document.fonts.ready.then(() => true)');
      },
      async key(key, code, virtualKey) {
        const params = { key, code, windowsVirtualKeyCode: virtualKey };
        await run('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params });
        await run('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
      },
      async screenshot(name) {
        await delay(190);
        const { data } = await run('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await fs.writeFile(path.join(root, 'docs', name), Buffer.from(data, 'base64'));
      },
    };
  }

  close() {
    for (const pending of this.pending.values()) clearTimeout(pending.timer);
    this.ws.close();
  }
}

async function start() {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'dayflow-browser-'));
  await fs.access(browser);
  const profile = path.join(work, 'profile');
  edge = spawn(browser, [
    '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--disable-sync', '--disable-extensions', '--disable-background-networking',
    '--no-default-browser-check', '--hide-scrollbars', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  edge.once('error', (error) => { console.error(error.message); cleanupFiles = false; });
  const [port, browserSocket] = await eventually(async () => {
    const [port, socket] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/);
    return port && socket && [port, socket];
  }, 'Edge did not start');
  cdp = await DevTools.open('ws://127.0.0.1:' + port + browserSocket);
  const info = await cdp.command('Browser.getVersion');
  console.log('Browser:', info.product);

  python = spawn(process.env.DAYFLOW_PYTHON || 'python', [
    '-u', 'sync-server/server.py', '--host', '127.0.0.1', '--port', '0', '--db', path.join(work, 'sync.db'),
    '--shutdown-on-stdin',
  ], { cwd: root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  let output = '';
  python.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  python.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const address = await eventually(() => output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], 'Python health server did not start');
  return address;
}

async function checkFile() {
  const page = await cdp.newPage(1360, 900);
  await page.navigate(pathToFileURL(path.join(root, 'index.html')).href);
  assert.equal(await page.evaluate("location.protocol"), 'file:');
  assert.equal(await page.evaluate("Dayflow.sync.defaultSyncServerUrl()"), '');
  assert.ok(await page.evaluate("document.querySelectorAll('.event').length > 0"));
  await page.evaluate("document.querySelector('#addEventBtn').focus(); document.querySelector('#addEventBtn').click(); true");
  await eventually(() => page.evaluate("document.querySelector('#eventDialog').open"), 'Event editor did not open');
  await page.key('y', 'KeyY', 89);
  assert.notEqual(await page.evaluate("Dayflow.store.state.view"), 'year');
  await page.key('Escape', 'Escape', 27);
  await eventually(() => page.evaluate("document.activeElement.id === 'addEventBtn'"), 'Dialog did not restore focus');
  await page.evaluate("document.querySelector('#view-week').focus(); true");
  await page.key('End', 'End', 35);
  assert.equal(await page.evaluate("document.activeElement.id"), 'view-year');
  await page.key('Home', 'Home', 36);
  assert.equal(await page.evaluate("document.activeElement.id"), 'view-day');
  await page.key('ArrowRight', 'ArrowRight', 39);
  assert.equal(await page.evaluate("document.activeElement.id"), 'view-week');
  await page.key('y', 'KeyY', 89);
  assert.equal(await page.evaluate("Dayflow.store.state.view"), 'year');
  assert.equal(await page.evaluate("document.querySelector('[role=tab][aria-selected=true]').id"), 'view-year');

  const literal = '样例 <em>名称</em> "引号"';
  await page.evaluate(`(() => {
    const state = Dayflow.store.state;
    const day = document.querySelector('[data-year-date$="-02-14"]');
    day.click();
    const key = day.dataset.yearDate;
    for (let i=0; i<5; i++) state.events.push({
      id: 'example-' + i, title: ${JSON.stringify(literal)}, date: key, start:'09:03', end:'09:25', notes:'', color:'sage',
    });
    Dayflow.store.saveEvents();
    Dayflow.render.renderAll();
    return true;
  })()`);
  assert.equal(await page.evaluate("document.querySelectorAll('.year-event-row').length"), 5);
  assert.equal(await page.evaluate("document.querySelector('.year-event-row').textContent.includes(" + JSON.stringify(literal) + ")"), true);
  assert.equal(await page.evaluate("!!document.querySelector('.year-event-row em')"), false);
  const date = await page.evaluate("Dayflow.store.state.yearSelectedKey");
  assert.equal(await page.evaluate("Dayflow.editor.quickDraft().date"), date);
  await page.evaluate("document.querySelector('[data-year-checkin]').click(); true");
  await page.evaluate("(() => { const input=document.querySelector('[data-year-checkin-note]'); input.value='复习完成'; input.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
  assert.equal(await page.evaluate("Dayflow.store.state.checkIns[Dayflow.store.state.yearSelectedKey].note"), '复习完成');
  await page.evaluate(`(() => {
    const key = Dayflow.store.state.yearSelectedKey;
    const changes = {
      'dayflow.anniversaries.v1': JSON.stringify([{id:'sample-anniv',title:'样例纪念日',month:2,day:14,sinceYear:2020,notes:'来自另一个窗口'}]),
      'dayflow.checkins.v1': JSON.stringify({[key]:{at:Date.now(),note:'跨窗口打卡'}}),
      'dayflow.table.zoom.v1': '1.45',
    };
    for (const [name,value] of Object.entries(changes)) {
      localStorage.setItem(name,value);
      window.dispatchEvent(new StorageEvent('storage',{key:name,newValue:value}));
    }
    return true;
  })()`);
  assert.match(await page.evaluate("document.querySelector('.year-anniv-row').textContent"), /第 \d+ 周年[\s\S]*来自另一个窗口/);
  assert.equal(await page.evaluate("document.querySelector('[data-year-checkin-note]').value"), '跨窗口打卡');
  assert.equal(await page.evaluate("document.querySelector('#zoomValue').textContent"), '145%');
  await page.evaluate("document.querySelector('[data-year-add-anniv]').click(); true");
  assert.equal(await page.evaluate("dayflowHandleBack()"), true);
  assert.equal(await page.evaluate("document.querySelector('#anniversaryDialog').open"), false);
  console.log('PASS file://, keyboard navigation, modal focus, escaped titles, annual details and multi-window storage');
}

async function calendarScroll(page, hour) {
  await page.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const viewport=document.querySelector('#calViewport');
    viewport.scrollTop=document.querySelector('#dayGrid').offsetHeight * ${hour} / 24;
    resolve(true);
  })))`);
}

async function checkDragAndPip(page) {
  await page.evaluate(`(() => {
    Dayflow.main.setView('day');
    Dayflow.main.jumpToDate(Dayflow.store.state.events.find(event => event.id === 'demo-retro').date);
    return true;
  })()`);
  await calendarScroll(page, 7);
  const geometry = await page.evaluate(`(() => {
    const viewport = document.querySelector('#calViewport');
    const card = document.querySelector('.event[data-id="demo-retro"]');
    const handle = card.querySelector('[data-resize="end"]');
    const desired = viewport.getBoundingClientRect().bottom - 29;
    viewport.scrollTop += handle.getBoundingClientRect().top - desired;
    const rect = handle.getBoundingClientRect();
    return {x:Math.round(rect.left + rect.width/2),y:Math.round(rect.top + rect.height/2),
      scroll:viewport.scrollTop,height:card.parentElement.getBoundingClientRect().height};
  })()`);
  const mouse = (type, x, y, buttons) => page.run('Input.dispatchMouseEvent', {
    type, x, y, buttons, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1,
  });
  await mouse('mouseMoved', geometry.x, geometry.y, 0);
  await mouse('mousePressed', geometry.x, geometry.y, 1);
  await mouse('mouseMoved', geometry.x, geometry.y + 8, 1);
  assert.equal(await page.evaluate("!!document.querySelector('.event.is-resizing')"), true);
  const finalScroll = await page.evaluate("document.querySelector('#calViewport').scrollTop");
  assert.ok(finalScroll > geometry.scroll, 'resize near the viewport edge did not autoscroll');
  const expectedEnd = await page.evaluate("Dayflow.date.minutesToTime(Dayflow.drag.detentMinute(960+" +
    ((8 + finalScroll - geometry.scroll) / geometry.height * 1440) + ",{},'resize',()=>{}))");
  await mouse('mouseReleased', geometry.x, geometry.y + 8, 0);
  assert.equal(await page.evaluate("Dayflow.store.state.events.find(event=>event.id==='demo-retro').end"), expectedEnd);
  const move = await page.evaluate(`(() => {
    const card = document.querySelector('.event[data-id="demo-retro"]');
    const rect = card.getBoundingClientRect();
    return {x:Math.round(rect.left + rect.width/2),y:Math.round(rect.top + rect.height/2)};
  })()`);
  await mouse('mousePressed', move.x, move.y, 1);
  await mouse('mouseMoved', move.x + 12, move.y - 12, 1);
  assert.equal(await page.evaluate("!!document.querySelector('.drag-ghost')"), true);
  await page.evaluate("window.dispatchEvent(new Event('blur')); true");
  assert.equal(await page.evaluate("!!document.querySelector('.drag-ghost')"), false);
  await mouse('mouseReleased', move.x + 12, move.y - 12, 0);
  assert.equal(await page.evaluate("Dayflow.store.state.events.find(event=>event.id==='demo-retro').end"), expectedEnd);

  const pip = await page.run('Runtime.evaluate', {
    expression: `(async () => {
      const state = Dayflow.store.state;
      const saved = state.events;
      try {
        const today = Dayflow.date.dateKey(new Date());
        state.events = Array.from({length:24}, (_,index)=>({
          id:'pip-example-' + index, title:'浮窗示例 '+index, date:today, start:'00:00', end:'23:59', color:'sky', notes:'说明',
        }));
        await Dayflow.pip.openPip();
        const win = Dayflow.pip.pipWindow;
        if (!win) return false;
        const doc = win.document;
        await new Promise(resolve=>win.requestAnimationFrame(()=>win.requestAnimationFrame(resolve)));
        const list = doc.querySelector('.pip-list');
        list.scrollTop = 72;
        const before = list.scrollTop;
        Dayflow.pip.renderPip();
        const after = doc.querySelector('.pip-list').scrollTop;
        const button = doc.querySelector('.pip-next-card');
        button.click();
        const edited = document.querySelector('#eventDialog').open;
        window.dayflowHandleBack();
        win.close();
        return before>0 && after===before && button.dataset.pipId==='pip-example-0' && edited;
      } finally {
        state.events = saved;
      }
    })()`, userGesture:true, returnByValue:true, awaitPromise:true,
  });
  assert.equal(pip.result.value, true, JSON.stringify(pip.exceptionDetails || pip.result));
  console.log('PASS native pointer capture, resize with edge autoscroll, canceled drag and PiP scroll/click');
}

async function checkHttp(address, shots) {
  const desktop = await cdp.newPage(1440, 1000);
  await desktop.navigate(address + '/');
  assert.equal(await desktop.evaluate("Dayflow.sync.defaultSyncServerUrl()"), address);
  await eventually(() => desktop.evaluate("navigator.serviceWorker.ready.then(() => true)"), 'Service worker did not install');
  if (shots) {
    await calendarScroll(desktop, 7.75);
    await desktop.screenshot('preview-desktop.png');
    await desktop.evaluate(`(() => {
      const state = Dayflow.store.state;
      window.previewState = {events:state.events, anniversaries:state.anniversaries, checkIns:state.checkIns};
      const year = new Date().getFullYear();
      const key = year + '-02-14';
      state.anniversaries = [{id:'preview-anniversary',title:'一起种下的第一株植物',calendar:'solar',month:2,day:14,
        sinceYear:year-4,color:'sage',notes:'给书桌边的常青藤换盆。'}];
      state.checkIns = {[key]:{at:new Date(year,1,14,10,25).getTime(),note:'完成本周整理'}};
      state.events = state.events.concat([{id:'preview-event',title:'周末图书馆',date:key,start:'09:30',end:'11:00',color:'sky',notes:''}]);
      Dayflow.main.setView('year');
      Dayflow.main.jumpToDate(key);
      return true;
    })()`);
    await desktop.screenshot('preview-year.png');
    await desktop.evaluate("Object.assign(Dayflow.store.state, window.previewState); delete window.previewState; true");
  }
  await checkDragAndPip(desktop);
  await desktop.evaluate(`(async () => {
    const res = await fetch('/api/auth/register', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:'browser-test@example.invalid',password:'example-development-password',name:'浏览器验收'}),
    });
    const auth=await res.json();
    if(!res.ok) throw Error(auth.message);
    localStorage.setItem('dayflow.sync.v1',JSON.stringify({...auth,serverUrl:location.origin,revision:null,autoSync:false}));
    return true;
  })()`);
  await desktop.run('Page.reload', { ignoreCache: true });
  try {
    await eventually(() => desktop.evaluate("window.Dayflow&&Dayflow.sync&&['pending','synced'].includes(Dayflow.sync.syncUiState())"), 'Reload with saved account failed');
  } catch (error) {
    const diagnostic=await desktop.evaluate("({url:location.href,title:document.title,text:document.body?.innerText?.slice(0,140),scripts:document.scripts.length,worker:!!navigator.serviceWorker?.controller,app:!!window.Dayflow})");
    throw new Error(error.message + ': ' + JSON.stringify(diagnostic), { cause:error });
  }
  assert.equal(await desktop.evaluate("Dayflow.sync.syncNow()"), true);
  assert.equal(await desktop.evaluate(`(async () => {
    const sync=JSON.parse(localStorage.getItem('dayflow.sync.v1'));
    const response=await fetch('/api/sync',{
      method:'PUT', headers:{Authorization:'Bearer '+sync.token,'Content-Type':'application/json'},
      body:JSON.stringify({baseRevision:sync.revision,data:{events:[]}}),
    });
    Dayflow.store.state.events[0].title='本机修改';
    Dayflow.store.saveEvents();
    await Dayflow.sync.syncNow();
    return response.ok && document.querySelector('#syncConflictDialog').open;
  })()`), true);
  await desktop.key('Escape', 'Escape', 27);
  assert.equal(await desktop.evaluate("!document.querySelector('#syncConflictDialog').open && !document.querySelector('#conflictNotice').hidden"), true);
  assert.equal(await desktop.evaluate("document.querySelector('#conflictNotice').click(); document.querySelector('#syncConflictDialog').open"), true);

  const mobile = await cdp.newPage(390, 844, true);
  await mobile.navigate(address + '/');
  await mobile.evaluate("Dayflow.main.setView('day'); true");
  const layout = await mobile.evaluate(`(() => {
    const head=document.querySelector('.cal-head').getBoundingClientRect();
    const day=document.querySelector('.day-head').getBoundingClientRect();
    const lunar=document.querySelector('.day-lunar').getBoundingClientRect();
    const dots=document.querySelector('.head-event-dots').getBoundingClientRect();
    return {head:head.height, day:day.height, dots:dots.top, lunar:lunar.bottom, width:innerWidth};
  })()`);
  assert.ok(layout.head >= layout.day && layout.day >= 64);
  assert.ok(layout.dots >= layout.lunar, JSON.stringify(layout));
  assert.equal(layout.width, 390);
  await mobile.evaluate("document.querySelector('#fab').click(); true");
  assert.ok(await mobile.evaluate("parseFloat(getComputedStyle(document.querySelector('#eventTitle')).fontSize)>=16"));
  await mobile.evaluate("window.dayflowHandleBack(); true");
  if (shots) {
    await mobile.evaluate(`(() => {
      const day = Dayflow.store.state.events.find(event => event.id === 'demo-standup');
      Dayflow.main.jumpToDate(day.date);
      return true;
    })()`);
    await calendarScroll(mobile, 7.75);
    await mobile.screenshot('preview-mobile.png');
  }
  console.log('PASS localhost, service worker, conflict reopen and mobile viewport');
}

async function checkAppAssets() {
  const page = await cdp.newPage(390, 844, true);
  const origin = 'https://appassets.local';
  const types = { '.html': 'text/html', '.js': 'application/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml', '.webmanifest':'application/manifest+json' };
  cdp.intercepts.set(page.sessionId, async ({ requestId, request }) => {
    const relative = new URL(request.url).pathname.slice('/www/'.length);
    const body = await fs.readFile(path.join(root, relative));
    await page.run('Fetch.fulfillRequest', { requestId, responseCode: 200, body: body.toString('base64'),
      responseHeaders: [{ name: 'Content-Type', value: (types[path.extname(relative)] || 'text/plain') + '; charset=utf-8' }] });
  });
  await page.run('Fetch.enable', { patterns: [{ urlPattern: origin + '/www/*' }] });
  await page.run('Page.addScriptToEvaluateOnNewDocument', { source: `window.DayflowNative = {
    getPlatform: ()=>'android', isSystemDark: () => true,
    setTheme: (theme) => { window.nativeTheme=theme; },
    fetchLocalSync: (id,url,method) => {
      window.nativeRequest={url,method};
      setTimeout(()=>window.dayflowNativeSyncResult(id,200,'{"service":"dayflow-sync"}'),0);
      return true;
    }
  };` });
  await page.navigate(origin + '/www/index.html');
  assert.equal(await page.evaluate("document.querySelector('#aboutPlatform').textContent"), 'Android');
  assert.equal(await page.evaluate("Dayflow.sync.defaultSyncServerUrl()"), '');
  assert.equal(await page.evaluate("document.documentElement.dataset.theme"), 'dark');
  await page.evaluate("document.querySelector('#syncBtn').click(); document.querySelector('#syncServerUrl').value='192.168.1.10:8787'; document.querySelector('#syncTestBtn').click(); true");
  await eventually(() => page.evaluate("document.querySelector('#toastText').textContent === '连接成功，服务器可用'"),
    'Mock native bridge did not complete the local sync request');
  assert.equal(await page.evaluate("window.nativeRequest.url"), 'http://192.168.1.10:8787/api/health');
  console.log('PASS appassets.local browser simulation and Android JS bridge contract');
}

async function main() {
  const shots = process.argv.includes('--screenshots');
  if (shots) await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  const address = await start();
  await checkFile();
  await checkHttp(address, shots);
  await checkAppAssets();
  assert.deepEqual(cdp.exceptions, []);
}

main().catch(error => {
  console.error(error);
  if (cdp?.exceptions.length) console.error(cdp.exceptions);
  process.exitCode = 1;
}).finally(async () => {
  if (python && python.exitCode === null) python.stdin.end('shutdown\n');
  if (cdp) {
    try { await cdp.command('Browser.close'); } catch (_) { /* browser already closed */ }
    cdp.close();
  }
  if (edge && edge.exitCode === null) edge.kill();
  if (work && cleanupFiles) {
    await delay(250);
    await fs.rm(work, { force: true, recursive: true, maxRetries: 4, retryDelay: 200 }).catch(() => {});
  }
});
