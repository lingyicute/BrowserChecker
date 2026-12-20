const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const rootDir = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');

function storage() {
  const values = new Map();
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
    values
  };
}

function harness() {
  let state, mounted;
  const listeners = new Map();
  const timers = new Map();
  let nextTimer = 0;
  const images = [];
  const context = {
    console: { log() {}, error() {} },
    navigator: { userAgent: 'Chrome/145.0.0.0', maxTouchPoints: 0 },
    location: { protocol: 'https:' },
    screen: { orientation: { type: 'landscape-primary', angle: 0 } },
    HTMLElement: { prototype: {} }, HTMLScriptElement: {},
    CSS: { supports: () => true }, URL: {},
    Image: class {
      constructor() { images.push(this); }
      removeAttribute() {}
    },
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: id => timers.delete(id),
    document: {
      addEventListener: (name, fn) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
      },
      removeEventListener: (name, fn) => listeners.get(name)?.delete(fn),
      getElementById: id => id === 'app' ? { hidden: true } : null,
      createElement: () => ({ getContext: () => null, canPlayType: () => '' })
    },
    Vue: {
      ref: value => ({ value }),
      computed: getter => ({ get value() { return getter(); } }),
      onMounted: fn => { mounted = fn; },
      createApp: options => ({ config: (context.appConfig = {}), mount() { state = options.setup(); } })
    }
  };
  context.window = {
    isSecureContext: true,
    matchMedia: () => ({ matches: false }),
    localStorage: storage(), sessionStorage: storage(),
    CSS: context.CSS, Promise, browserCheckerRender() {}
  };
  // 仅在测试 VM 中暴露闭包，不增加生产脚本的公共 API。
  const instrumented = source.replace('    return {\n      userAgent,', `
    globalThis.internals = { detectEnvironment, getSkipReason, checkModernFeatures,
      detectBrowserInfo, generateRecommendation, testImageDecode, testStorage, testIndexedDB,
      releaseWebGLContext, animateScore };
    return {\n      userAgent,`);
  vm.runInNewContext(instrumented, context);
  return { context, state, api: context.internals, timers, images, listeners,
    mounted: () => mounted(),
    runTimers(delay) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay === delay) { timers.delete(id); timer.fn(); }
      }
    }
  };
}

function completeImages(h) {
  for (const image of h.images) {
    image.naturalWidth = image.naturalHeight = 1;
    if (image.onload) image.onload();
  }
}

async function detect(h) {
  h.api.detectEnvironment();
  const pending = h.api.checkModernFeatures();
  completeImages(h);
  await pending;
  return name => h.state.detectionResults.value.find(item => item.name === name);
}

test('browser policy and warning template remain stable', () => {
  const lock = require('./fixtures/policy-lock.json');
  const hash = text => createHash('sha256').update(text).digest('hex');
  const policy = source.slice(source.indexOf('    // 检测浏览器类型和版本'), source.indexOf('    // 收尾'));
  assert.equal(hash(policy), lock.policySha256);
  const html = fs.readFileSync(path.join(rootDir, 'templates', 'app.html'), 'utf8');
  const warning = html.slice(html.indexOf('      <!-- 国产/套壳浏览器警告块 -->'), html.indexOf('      <!-- 内核版本及建议块 -->'));
  assert.equal(hash(warning), lock.warningSha256);
});

test('protected classification, deduction and disguised-version boundaries (378 combinations)', () => {
  const h = harness();
  const markers = ['HeyTap', 'Quark', 'baidu', 'xweb', 'miuibrowser', 'mibrowser', 'WeChat', 'MicroMessenger', 'QQ'];
  for (const marker of markers) {
    for (const version of [109, 110, 111, 119, 120, 129, 130, 137, 138, 144, 145, 150, 151, 999]) {
      for (const initial of [100, 90, 10]) {
        h.context.navigator.userAgent = `${marker} Chrome/${version}.0.0.0 Safari/537.36`;
        h.state.totalScore.value = initial;
        h.api.detectBrowserInfo();
        const webview = /WeChat|MicroMessenger|QQ/.test(marker);
        assert.equal(h.state.browserType.value, webview ? '套壳浏览器' : '国产浏览器');
        assert.equal(h.state.totalScore.value, Math.max(0, initial - (webview ? 20 : 30) - (version === 110 ? 40 : 50)));
        assert.equal(h.state.chromeVersion.value, version > 110 ? `疑似恶意伪装成 ${version} 的 109` : version);
        assert.ok(h.state.switchSuggestion.value.length > 0);
        if (version > 110) assert.match(h.state.recommendation.value, /疑似在恶意伪装/);
      }
    }
  }
  h.context.navigator.userAgent = 'Quark QQ Chrome/145.0';
  h.state.totalScore.value = 100;
  h.api.detectBrowserInfo();
  assert.equal(h.state.browserType.value, '套壳浏览器');
  assert.equal(h.state.totalScore.value, 30);
  h.context.navigator.userAgent = 'OPiOS/3.0 QQFooChrome/110.0 Edge/18.0';
  h.state.totalScore.value = 100;
  h.api.detectBrowserInfo();
  assert.equal(h.state.browserType.value, '套壳浏览器');
  assert.equal(h.state.chromeVersion.value, 110);
  assert.equal(h.state.totalScore.value, 40);
});

test('Chromium version score tiers track the current Stable baseline', () => {
  for (const [version, penalty] of [[109,50],[110,40],[127,40],[128,30],[137,30],[138,20],[145,20],[146,10],[152,10],[153,0],[158,0],[159,0]]) {
    const h = harness();
    h.context.navigator.userAgent = `Chrome/${version}.0.0.0`;
    h.api.detectBrowserInfo();
    assert.equal(h.state.totalScore.value, 100 - penalty);
  }
});

test('Chromium upgrade recommendations track the current Stable baseline', () => {
  for (const [version, text] of [
    [128, '严重过时'], [129, '落后较多'], [143, '落后较多'],
    [144, '有些落后'], [152, '有些落后'], [153, '较新'],
    [157, '较新'], [158, '处于最新前沿'], [159, '处于最新前沿']
  ]) {
    const h = harness();
    h.context.navigator.userAgent = `Chrome/${version}.0.0.0`;
    h.api.detectBrowserInfo();
    assert.ok(h.state.recommendation.value.includes(text), `Chromium ${version}`);
  }
});

test('iOS Chrome is labelled as WebKit-based Chrome, not as a Chromium engine', () => {
  const h = harness();
  h.context.navigator.userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/157.0.0.0 Mobile/15E148 Safari/604.1';
  h.api.detectEnvironment();
  h.api.detectBrowserInfo();
  assert.equal(h.state.browserType.value, 'Chrome（iOS）');
  assert.equal(h.state.isChromeEngine.value, false);
  assert.equal(h.state.totalScore.value, 100);
  assert.match(h.state.recommendation.value, /未使用 Chromium 内核/);
  h.context.navigator.userAgent = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36';
  h.api.detectBrowserInfo();
  assert.equal(h.state.browserType.value, 'Chromium');
  assert.equal(h.state.isChromeEngine.value, true);
});

test('iOS Firefox is not Safari or Chromium', () => {
  const h = harness();
  h.context.navigator.userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 FxiOS/143.0 Mobile/15E148 Safari/605.1.15';
  h.api.detectEnvironment();
  h.api.detectBrowserInfo();
  assert.equal(h.state.browserType.value, 'Firefox');
  assert.equal(h.state.isChromeEngine.value, false);
  assert.equal(h.state.isIOSDevice.value, true);
});

test('legacy and mobile engine aliases are separated from Chromium version penalties', () => {
  for (const [ua, type, major] of [
    ['Windows NT 10.0 Chrome/42.0 Safari/537.36 Edge/18.19041', 'Edge', 0],
    ['iPhone AppleWebKit/605.1.15 EdgiOS/157.0 Mobile/15E148 Safari/605.1', 'Edge（iOS）', 0],
    ['iPhone AppleWebKit/605.1.15 OPiOS/3.3 Mobile/15E148 Safari/605.1', 'Opera（iOS）', 0],
    ['iPhone AppleWebKit/605.1.15 OPT/4.0 Safari/605.1', 'Opera（iOS）', 0],
    ['(Linux; Android 15; wv) Chrome/158.0 Mobile Safari/537.36', 'Android WebView', 158],
    ['Linux Chromium/158.0 Safari/537.36', 'Chromium', 158],
    ['Linux HeadlessChrome/158.0 Safari/537.36', 'Chromium', 158],
    ['Windows NT 10.0 Chrome/158.0 Edg/158.0', 'Edge', 158],
    ['Linux Chrome/158.0 OPR/129.0', 'Opera', 158],
    ['FakeChrome/25 Edgy/27 NotFirefox/5', '未知浏览器', 0]
  ]) {
    const h = harness();
    h.context.navigator.userAgent = ua;
    h.api.detectBrowserInfo();
    assert.equal(h.state.browserType.value, type, ua);
    assert.equal(h.state.isChromeEngine.value, major > 0, ua);
    assert.equal(h.state.chromeVersion.value, major, ua);
    assert.equal(h.state.totalScore.value, 100, ua);
  }
});

test('recommendations describe evaluated results without inferring whole-site compatibility', () => {
  const h = harness();
  h.state.detectionResults.value = [{ supported: true }, { supported: false }, { skipped: true }];
  h.api.detectBrowserInfo();
  assert.match(h.state.recommendation.value, /评估的 2 项.*1 项受支持（50%）/);
  h.state.detectionResults.value = [];
  h.api.generateRecommendation();
  assert.match(h.state.recommendation.value, /无法给出支持率/);
  assert.equal(h.state.getSupportRate(), null);
});

for (const [name, ua, touches, ios, mobile] of [
  ['iPad desktop UA', 'Macintosh', 5, true, true],
  ['Mac', 'Macintosh', 0, false, false],
  ['Android tablet', 'Linux; Android 15', 5, false, true],
  ['Linux', 'X11; Linux x86_64', 0, false, false]
]) {
  test(`environment: ${name}`, () => {
    const h = harness();
    Object.assign(h.context.navigator, { userAgent: ua, maxTouchPoints: touches });
    h.api.detectEnvironment();
    assert.equal(h.state.isIOSDevice.value, ios);
    assert.equal(h.state.isMobileDevice.value, mobile);
  });
}

test('secure and file-origin exclusions; localhost remains eligible', () => {
  const h = harness();
  h.context.window.isSecureContext = false;
  h.api.detectEnvironment();
  assert.match(h.api.getSkipReason({ secure: true }), /安全上下文/);
  h.context.location.protocol = 'file:';
  h.context.window.isSecureContext = true;
  h.api.detectEnvironment();
  assert.equal(h.api.getSkipReason({ secure: true }), null);
  assert.match(h.api.getSkipReason({ secure: true, siteOrigin: true }), /file:/);
  h.context.location.protocol = 'https:';
  h.context.window.origin = 'null';
  h.api.detectEnvironment();
  assert.match(h.api.getSkipReason({ secure: true, siteOrigin: true }), /不透明来源/);
  h.context.window.origin = 'http://localhost:4173';
  h.context.location.protocol = 'http:';
  h.api.detectEnvironment();
  assert.equal(h.api.getSkipReason({ secure: true, siteOrigin: true }), null);
});

test('iOS notification exception distinguishes tabs from standalone apps', async () => {
  const h = harness();
  h.context.navigator.userAgent = 'iPhone';
  let find = await detect(h);
  assert.equal(find('Web Notifications').skipped, true);
  h.context.navigator.standalone = true;
  find = await detect(h);
  assert.equal(find('Web Notifications').skipped, false);
});

test('storage probe preserves existing values, including colliding probe keys', () => {
  const h = harness();
  for (const name of ['localStorage', 'sessionStorage']) {
    h.context.window[name].setItem('__browserchecker_probe__', 'keep');
    h.context.window[name].setItem('user-data', 'unchanged');
  }
  assert.equal(h.api.testStorage(), true);
  for (const name of ['localStorage', 'sessionStorage']) {
    assert.deepEqual([...h.context.window[name].values], [['__browserchecker_probe__', 'keep'], ['user-data', 'unchanged']]);
  }
});

for (const name of ['SecurityError', 'NotAllowedError', 'QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED']) {
  test(`storage ${name} is skipped rather than unsupported`, () => {
    const h = harness();
    h.context.window.sessionStorage.setItem = () => { throw { name }; };
    assert.equal(h.api.testStorage().skipped, true);
    assert.equal(h.context.window.localStorage.values.size, 0);
  });
}

test('storage missing removeItem or throwing null is unsupported without writing probe keys', () => {
  const h = harness();
  let writes = 0;
  h.context.window.localStorage = { getItem: () => null, setItem: () => { writes++; } };
  assert.equal(h.api.testStorage(), false);
  assert.equal(writes, 0);
  h.context.window.localStorage = {
    getItem: () => null,
    setItem: () => { throw null; },
    removeItem: () => {}
  };
  assert.equal(h.api.testStorage(), false);
});

test('blocked storage getter is skipped; absent storage is unsupported', () => {
  const h = harness();
  Object.defineProperty(h.context.window, 'localStorage', { configurable: true, get() { throw { name: 'SecurityError' }; } });
  assert.equal(h.api.testStorage().skipped, true);
  delete h.context.window.localStorage;
  assert.equal(h.api.testStorage(), false);
});

test('silent storage write failures are unsupported and cleaned up', () => {
  const h = harness();
  h.context.window.localStorage.setItem = () => {};
  assert.equal(h.api.testStorage(), false);
  assert.equal(h.context.window.localStorage.values.size, 0);
});

for (const outcome of ['load', 'error', 'timeout', 'csp']) {
  test(`image ${outcome} settles once and cleans handlers, timers and CSP listener`, async () => {
    const h = harness();
    const promise = h.api.testImageDecode('data:image/webp;base64,test');
    const image = h.images[0];
    if (outcome === 'load') completeImages(h);
    if (outcome === 'error') { image.onerror(); h.runTimers(100); }
    if (outcome === 'timeout') h.runTimers(2000);
    if (outcome === 'csp') {
      image.onerror();
      for (const fn of h.listeners.get('securitypolicyviolation')) {
        fn({ effectiveDirective: 'img-src', blockedURI: 'data', disposition: 'enforce' });
      }
    }
    const result = await promise;
    if (outcome === 'load') assert.equal(result, true);
    else if (outcome === 'error') assert.equal(result, false);
    else assert.equal(result.skipped, true);
    assert.equal(h.timers.size, 0);
    assert.equal(h.listeners.get('securitypolicyviolation').size, 0);
    assert.equal(image.onload, null);
    assert.equal(image.onerror, null);
  });
}

test('report-only or unrelated CSP violations do not skip a valid image', async () => {
  const h = harness();
  const promise = h.api.testImageDecode('data:image/webp;base64,test');
  for (const fn of h.listeners.get('securitypolicyviolation')) {
    fn({ effectiveDirective: 'img-src', blockedURI: 'data', disposition: 'report' });
    fn({ effectiveDirective: 'script-src', blockedURI: 'data', disposition: 'enforce' });
  }
  completeImages(h);
  assert.equal(await promise, true);
});

for (const mode of ['webgl2', 'webgl', 'experimental-webgl', 'none']) {
  test(`WebGL ${mode}: correct result and immediate resource release`, async () => {
    const h = harness();
    let released = 0;
    h.context.document.createElement = () => ({ getContext: name => name === mode ? {
      getExtension: () => ({ loseContext: () => { released++; } })
    } : null });
    const find = await detect(h);
    const result = find('WebGL 2.0');
    assert.equal(result.supported, mode === 'webgl2');
    assert.equal(result.skipped, mode === 'none');
    assert.equal(released, mode === 'none' ? 0 : 1);
  });
}

test('legacy window.orientation does not imply modern Screen Orientation support', async () => {
  const h = harness();
  h.context.screen = {};
  h.context.window.orientation = 0;
  const find = await detect(h);
  assert.equal(find('Screen Orientation API').supported, false);
});

test('Geolocation and Gamepad are skipped on insecure origins', async () => {
  const h = harness();
  h.context.window.isSecureContext = false;
  const find = await detect(h);
  assert.equal(find('Geolocation API').skipped, true);
  assert.equal(find('Gamepad API').skipped, true);
});

test('feature score, sorting, support rate and notice counts exclude skipped items', async () => {
  const h = harness();
  await detect(h);
  const items = h.state.detectionResults.value;
  assert.equal(items.length, 105);
  assert.equal(new Set(items.map(item => item.name)).size, items.length);
  const supported = items.filter(i => i.supported).length;
  const unsupported = items.filter(i => !i.supported && !i.skipped).length;
  assert.equal(h.state.totalScore.value, 100 - unsupported * 2);
  assert.equal(h.state.getSupportRate(), Math.round(supported / (supported + unsupported) * 100));
  assert.equal(h.state.getSupportedFeaturesCount(), supported);
  assert.equal(h.state.getUnsupportedFeaturesCount(), unsupported);
  assert.equal(h.state.getSkippedFeaturesCount(), items.length - supported - unsupported);
  assert.equal(h.state.skipNotices.value.reduce((sum, item) => sum + item.count, 0), h.state.getSkippedFeaturesCount());
  const rank = i => i.skipped ? 2 : (i.supported ? 0 : 1);
  assert.deepEqual(items.map(rank), items.map(rank).sort());
});

test('new Baseline and ECMAScript features are detected without navigation or permission side effects', async () => {
  const h = harness();
  const doNotInvoke = () => { assert.fail('capability probes must not navigate or invoke iterator APIs'); };
  h.context.window.navigation = { navigate: doNotInvoke, entries: doNotInvoke };
  h.context.Math = Object.assign(Object.create(Math), {
    sumPrecise(values) {
      assert.deepEqual(Array.from(values), [1e20, 0.1, -1e20]);
      return 0.1;
    }
  });
  h.context.Iterator = function Iterator() {};
  h.context.Iterator.concat = doNotInvoke;
  h.context.Intl = Object.assign(Object.create(Intl), { Locale: function Locale() {} });
  h.context.Intl.Locale.prototype.getWeekInfo = doNotInvoke;
  const find = await detect(h);
  for (const name of ['Navigation API', 'Math.sumPrecise()', 'Iterator.concat()',
    'Intl.Locale 信息 API', 'CSS field-sizing', 'CSS :open 选择器']) {
    assert.equal(find(name).supported, true, name);
    assert.equal(find(name).skipped, false, name);
  }
});

test('new feature probes reject incomplete or non-callable API placeholders', async () => {
  const h = harness();
  h.context.window.navigation = { navigate: {}, entries: () => [] };
  h.context.Math = Object.assign(Object.create(Math), { sumPrecise: {} });
  h.context.Iterator = { concat: null };
  h.context.Intl = { Locale: function Locale() {} };
  const find = await detect(h);
  for (const name of ['Navigation API', 'Math.sumPrecise()', 'Iterator.concat()', 'Intl.Locale 信息 API']) {
    assert.equal(find(name).supported, false, name);
    assert.equal(find(name).skipped, false, name);
  }
});

const newFeatureNames = ['Set 集合运算方法', 'Iterator Helpers', 'RegExp.escape()', 'Float16Array',
  'Uint8Array Base64 / Hex 编解码', 'Temporal API', 'CSS @scope', 'CSS @starting-style', 'CSS @property',
  'CSS subgrid', 'CSS text-wrap: balance', 'CSS 锚点定位', 'CSS Custom Highlight API',
  '声明式 Shadow DOM / setHTMLUnsafe()', 'Invoker Commands（commandfor）', 'Element.moveBefore()', 'scrollend 事件',
  'URLPattern API', 'Import Maps', 'OffscreenCanvas', 'Web Crypto API', 'WebCodecs API',
  'Prioritized Task Scheduling（scheduler.postTask）', 'Web Serial API', 'WebHID API'];

test('ES2025+, CSS and platform additions are detected without invoking any interface', async () => {
  const h = harness();
  const doNotInvoke = () => { assert.fail('capability probes must not invoke the detected interface'); };
  const ctor = (proto = {}) => Object.assign(function Ctor() { doNotInvoke(); }, { prototype: proto });
  const w = h.context.window;
  h.context.Set = ctor({ union: doNotInvoke, intersection: doNotInvoke, difference: doNotInvoke, isSubsetOf: doNotInvoke });
  h.context.Iterator = ctor({ map: doNotInvoke, filter: doNotInvoke, take: doNotInvoke, toArray: doNotInvoke });
  h.context.RegExp = Object.assign(ctor(), { escape: doNotInvoke });
  h.context.Float16Array = ctor();
  h.context.Math = Object.assign(Object.create(Math), { f16round: doNotInvoke });
  h.context.Uint8Array = Object.assign(ctor({ toBase64: doNotInvoke, toHex: doNotInvoke }), { fromBase64: doNotInvoke, fromHex: doNotInvoke });
  h.context.Temporal = { Now: { instant: doNotInvoke, plainDateISO: doNotInvoke }, PlainDate: ctor() };
  Object.assign(w, { CSSScopeRule: ctor(), CSSStartingStyleRule: ctor(), CSSPropertyRule: ctor(), Highlight: ctor(),
    HTMLTemplateElement: ctor({ shadowRootMode: '' }), Element: ctor({ setHTMLUnsafe: doNotInvoke, moveBefore: doNotInvoke }),
    HTMLButtonElement: ctor({ commandForElement: null }), CommandEvent: ctor(),
    URLPattern: ctor(), OffscreenCanvas: ctor(), VideoDecoder: ctor(), scheduler: { postTask: doNotInvoke },
    crypto: { getRandomValues: doNotInvoke, randomUUID: doNotInvoke, subtle: { digest: doNotInvoke, encrypt: doNotInvoke } } });
  Object.assign(h.context.CSS, { registerProperty: doNotInvoke, highlights: { set: doNotInvoke, delete: doNotInvoke } });
  h.context.document.onscrollend = null;
  h.context.HTMLScriptElement.supports = type => type === 'importmap';
  Object.assign(h.context.navigator, { serial: { requestPort: doNotInvoke }, hid: { requestDevice: doNotInvoke } });
  const find = await detect(h);
  for (const name of newFeatureNames) {
    assert.equal(find(name).supported, true, name);
    assert.equal(find(name).skipped, false, name);
  }
  assert.equal(h.state.detectionResults.value.length, 105);
});

test('ES2025+, CSS and platform additions reject partial or placeholder interfaces', async () => {
  const h = harness();
  const w = h.context.window;
  h.context.Set = Object.assign(function Set() {}, { prototype: { union: () => {} } });
  h.context.Iterator = Object.assign(function Iterator() {}, { prototype: { map: () => {}, filter: () => {}, take: () => {} } });
  h.context.RegExp = { escape: () => {} };
  h.context.Float16Array = {};
  h.context.Uint8Array = Object.assign(function Uint8Array() {}, { fromBase64: () => {}, prototype: {} });
  h.context.Temporal = { Now: {}, PlainDate: function PlainDate() {} };
  h.context.CSS = w.CSS = { supports: () => false, registerProperty: () => {}, highlights: {} };
  Object.assign(w, { CSSScopeRule: {}, CSSStartingStyleRule: null, Highlight: function Highlight() {},
    HTMLTemplateElement: function HTMLTemplateElement() {}, Element: function Element() {},
    HTMLButtonElement: Object.assign(function HTMLButtonElement() {}, { prototype: { commandForElement: null } }),
    URLPattern: {}, OffscreenCanvas: undefined, VideoDecoder: null, scheduler: { postTask: {} },
    crypto: { getRandomValues: () => {}, randomUUID: () => {} } });
  h.context.HTMLScriptElement.supports = () => false;
  Object.assign(h.context.navigator, { serial: {}, hid: { requestDevice: null } });
  const find = await detect(h);
  for (const name of newFeatureNames) {
    assert.equal(find(name).supported, false, name);
    assert.equal(find(name).skipped, false, name);
  }
});

test('Web Serial and WebHID are skipped on mobile, Web Crypto and WebCodecs on insecure origins', async () => {
  const mobile = harness();
  mobile.context.navigator.userAgent = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/157.0.0.0 Mobile Safari/537.36';
  const findMobile = await detect(mobile);
  for (const name of ['Web Serial API', 'WebHID API']) assert.equal(findMobile(name).reason, '当前移动端环境未提供此 API');
  const insecure = harness();
  insecure.context.window.isSecureContext = false;
  const findInsecure = await detect(insecure);
  for (const name of ['Web Crypto API', 'WebCodecs API']) assert.match(findInsecure(name).reason, /安全上下文/);
});

test('missing requestAnimationFrame does not overwrite the score with 50', () => {
  const h = harness();
  h.state.totalScore.value = 86;
  h.api.animateScore();
  assert.equal(h.state.displayScore.value, 86);
});

test('reduced motion bypasses JavaScript score animation', () => {
  const h = harness();
  h.context.window.matchMedia = () => ({ matches: true });
  h.context.window.requestAnimationFrame = () => { throw new Error('must not animate'); };
  h.state.totalScore.value = 72;
  h.api.animateScore();
  assert.equal(h.state.displayScore.value, 72);
});

test('reduced motion finishes loading synchronously without scheduling a fade timer', async () => {
  const h = harness();
  h.context.window.matchMedia = () => ({ matches: true });
  const pending = h.mounted();
  completeImages(h);
  await pending;
  assert.equal(h.state.isFadingOut.value, true);
  assert.equal(h.state.isLoading.value, false);
  assert.equal(h.timers.size, 0);
});

test('initialization failure always exits loading and does not invent a 50-point score', async () => {
  const h = harness();
  h.state.browserType.value = '国产浏览器';
  h.state.isChromeEngine.value = true;
  h.state.chromeVersion.value = 109;
  h.state.switchSuggestion.value = 'stale';
  h.state.userAgent.value = 'stale';
  Object.defineProperty(h.context.navigator, 'userAgent', { get() { throw new Error('environment failure'); } });
  await h.mounted();
  h.runTimers(800);
  assert.equal(h.state.isLoading.value, false);
  assert.equal(h.state.detectionError.value, true);
  assert.equal(h.state.totalScore.value, null);
  assert.equal(h.state.displayScore.value, null);
  assert.equal(h.state.browserType.value, '');
  assert.equal(h.state.isChromeEngine.value, false);
  assert.equal(h.state.chromeVersion.value, 0);
  assert.equal(h.state.switchSuggestion.value, '');
  assert.equal(h.state.userAgent.value, '');
  assert.equal(h.state.detectionResults.value.length, 0);
});


test('blocked optional environment APIs do not abort detection', async () => {
  const h = harness();
  h.context.window.matchMedia = () => { throw new Error('blocked'); };
  Object.defineProperty(h.context.navigator, 'userAgentData', { get() { throw new Error('blocked'); } });
  const pending = h.mounted();
  completeImages(h);
  await pending;
  h.runTimers(800);
  assert.equal(h.state.detectionError.value, false);
  assert.equal(h.state.isLoading.value, false);
  assert.equal(h.state.detectionResults.value.length, 105);
});

test('animation exceptions cannot invalidate a completed score', () => {
  const h = harness();
  h.context.window.requestAnimationFrame = () => { throw new Error('blocked'); };
  h.state.totalScore.value = 84;
  h.api.animateScore();
  assert.equal(h.state.displayScore.value, 84);
});

test('animation uses frame timestamps, stays bounded and ends at the exact score', () => {
  const h = harness();
  let next;
  h.context.window.requestAnimationFrame = callback => { next = callback; };
  h.state.totalScore.value = 84;
  h.api.animateScore();
  assert.equal(h.state.displayScore.value, 84); // Even if the first frame never runs.
  next(10000);
  assert.equal(h.state.displayScore.value, 0);
  next(10750);
  assert.equal(h.state.displayScore.value, 79);
  next(11500);
  assert.equal(h.state.displayScore.value, 84);
});

test('hidden pages immediately get the final score without scheduling animation', () => {
  const h = harness();
  h.context.document.hidden = true;
  let calls = 0;
  h.context.window.requestAnimationFrame = () => { calls++; };
  h.state.totalScore.value = 82;
  h.api.animateScore();
  assert.equal(h.state.displayScore.value, 82);
  assert.equal(calls, 0);
});

test('explicit Permissions Policy denial skips features without deducting points', async () => {
  const h = harness();
  const names = ['geolocation', 'gamepad', 'usb', 'bluetooth', 'payment', 'web-share',
    'idle-detection', 'midi', 'screen-wake-lock', 'xr-spatial-tracking',
    'publickey-credentials-get', 'clipboard-read', 'clipboard-write'];
  h.context.document.featurePolicy = { features: () => names, allowsFeature: () => false };
  const find = await detect(h);
  for (const name of ['Geolocation API', 'Gamepad API', 'WebUSB', 'Web Bluetooth',
    'Payment Request API', 'Web Share API', 'Idle Detection API', 'Web MIDI API', 'Screen Wake Lock API',
    'WebXR Device API', 'WebAuthn', 'Clipboard API']) {
    assert.equal(find(name).skipped, true, name);
    assert.match(find(name).reason, /Permissions Policy/);
  }
  assert.equal(h.state.totalScore.value, 100 - h.state.getUnsupportedFeaturesCount() * 2);
});

test('WebAuthn skips on create-policy denial and Clipboard only skips when both read and write are denied', async () => {
  const h = harness();
  h.context.document.permissionsPolicy = {
    features: () => ['publickey-credentials-create', 'clipboard-read', 'clipboard-write'],
    allowsFeature: name => name === 'clipboard-write'
  };
  const find = await detect(h);
  assert.equal(find('WebAuthn').skipped, true);
  assert.equal(find('Clipboard API').skipped, false);
});

test('unknown, allowed, missing or broken policy introspection does not bypass detection', () => {
  const h = harness();
  const feature = { policy: 'usb' };
  for (const policy of [undefined, {},
    { features: () => [], allowsFeature: () => false },
    { features: () => ['usb'], allowsFeature: () => true },
    { features: () => ['usb'], allowsFeature: () => undefined },
    { features: () => { throw new Error('blocked'); } }]) {
    h.context.document.permissionsPolicy = policy;
    assert.equal(h.api.getSkipReason(feature), null);
  }
});

function indexedDBMock(h) {
  const request = {};
  const read = { result: 'ok' };
  const transaction = { objectStore: () => ({ get: () => read }) };
  const calls = { deleted: [], closed: 0, writes: 0, aborted: 0 };
  const database = {
    createObjectStore: () => ({ put() { calls.writes++; } }),
    transaction: () => transaction,
    close() { calls.closed++; }
  };
  request.result = database;
  request.transaction = { abort() { calls.aborted++; } };
  h.context.window.indexedDB = {
    open(name) { calls.name = name; return request; },
    deleteDatabase(name) { calls.deleted.push(name); }
  };
  return { request, read, transaction, calls };
}

test('IndexedDB requires a completed read/write transaction and deletes only its probe', async () => {
  const h = harness();
  const m = indexedDBMock(h);
  const pending = h.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  m.request.onsuccess();
  m.transaction.oncomplete();
  assert.equal(await pending, true);
  assert.equal(m.calls.writes, 1);
  assert.equal(m.calls.closed, 1);
  assert.deepEqual(m.calls.deleted, [m.calls.name]);
  assert.equal(h.timers.size, 0);
});

test('IndexedDB absence and silent readback failure are unsupported', async () => {
  const h = harness();
  assert.equal(await h.api.testIndexedDB(), false);
  const m = indexedDBMock(h);
  const pending = h.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  m.request.onsuccess();
  m.read.result = undefined;
  m.transaction.oncomplete();
  assert.equal(await pending, false);
  assert.equal(m.calls.closed, 1);
});

for (const name of ['SecurityError', 'NotAllowedError', 'QuotaExceededError', 'InvalidStateError', 'UnknownError']) {
  test(`IndexedDB ${name}: synchronous access and asynchronous open errors are skipped`, async () => {
    const h = harness();
    Object.defineProperty(h.context.window, 'indexedDB', { configurable: true, get() { throw { name }; } });
    assert.equal((await h.api.testIndexedDB()).skipped, true);
    delete h.context.window.indexedDB;
    const m = indexedDBMock(h);
    const pending = h.api.testIndexedDB();
    m.request.error = { name };
    m.request.onerror();
    assert.equal((await pending).skipped, true);
    assert.equal(h.timers.size, 0);
  });
}

for (const mode of ['blocked', 'timeout', 'collision']) {
  test(`IndexedDB ${mode}: no existing database is modified or deleted`, async () => {
    const h = harness();
    const m = indexedDBMock(h);
    const pending = h.api.testIndexedDB();
    if (mode === 'blocked') m.request.onblocked();
    if (mode === 'timeout') h.runTimers(2000);
    if (mode === 'collision') m.request.onsuccess();
    assert.equal((await pending).skipped, true);
    if (mode !== 'collision') {
      m.request.onupgradeneeded({ oldVersion: 0 });
      assert.equal(m.calls.aborted, 1);
      m.request.onsuccess();
    }
    assert.equal(m.calls.writes, 0);
    assert.equal(m.calls.closed, 1);
    assert.deepEqual(m.calls.deleted, []);
    assert.equal(h.timers.size, 0);
  });
}

test('IndexedDB timeout after upgrade cleans up the eventual successful connection', async () => {
  const h = harness();
  const m = indexedDBMock(h);
  const pending = h.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  h.runTimers(2000);
  assert.equal((await pending).skipped, true);
  m.request.onsuccess();
  assert.equal(m.calls.closed, 1);
  assert.deepEqual(m.calls.deleted, [m.calls.name]);
});

test('IndexedDB aborted transaction reports policy restrictions and cleans up', async () => {
  const h = harness();
  const m = indexedDBMock(h);
  const pending = h.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  m.request.onsuccess();
  m.transaction.error = { name: 'QuotaExceededError' };
  m.transaction.onabort();
  assert.equal((await pending).skipped, true);
  assert.equal(m.calls.closed, 1);
  assert.deepEqual(m.calls.deleted, [m.calls.name]);
});


test('storage collisions or broken getItem shims cannot cause an infinite synchronous loop', () => {
  const h = harness();
  let reads = 0;
  h.context.window.localStorage.getItem = () => { reads++; return 'occupied'; };
  h.context.window.localStorage.setItem = () => { throw new Error('must not overwrite'); };
  assert.equal(h.api.testStorage().skipped, true);
  assert.equal(reads, 8);
});

test('storage collision retry preserves the colliding value and removes only its own key', () => {
  const h = harness();
  const s = h.context.window.localStorage;
  const get = s.getItem;
  let collision;
  s.getItem = key => {
    if (!collision) { collision = key; s.setItem(key, 'keep'); }
    return get(key);
  };
  assert.equal(h.api.testStorage(), true);
  assert.deepEqual([...s.values], [[collision, 'keep']]);
});

for (const property of ['mobile', 'maxTouchPoints', 'standalone']) {
  test(`blocked optional ${property} getter does not invalidate all feature results`, async () => {
    const h = harness();
    h.context.navigator.userAgent = 'Macintosh';
    h.context.navigator.userAgentData = {};
    const object = property === 'mobile' ? h.context.navigator.userAgentData : h.context.navigator;
    Object.defineProperty(object, property, { get() { throw new Error('blocked optional hint'); } });
    const pending = h.mounted();
    completeImages(h);
    await pending;
    h.runTimers(800);
    assert.equal(h.state.detectionError.value, false);
    assert.equal(h.state.detectionResults.value.length, 105);
  });
}

test('score animation finishes even if frames stop after the first callback', () => {
  const h = harness();
  let next;
  h.context.window.requestAnimationFrame = callback => { next = callback; return 42; };
  h.state.totalScore.value = 84;
  h.api.animateScore();
  next(0);
  assert.equal(h.state.displayScore.value, 0);
  h.runTimers(1600);
  assert.equal(h.state.displayScore.value, 84);
  next(500); // A late queued frame must not overwrite the final score.
  assert.equal(h.state.displayScore.value, 84);
  assert.equal(h.timers.size, 0);
});

test('hiding a page mid-animation finalizes its score and removes listeners', () => {
  const h = harness();
  let next;
  h.context.window.requestAnimationFrame = callback => { next = callback; };
  h.state.totalScore.value = 84;
  h.api.animateScore();
  next(0);
  h.context.document.hidden = true;
  for (const fn of h.listeners.get('visibilitychange') || []) fn();
  assert.equal(h.state.displayScore.value, 84);
  assert.equal(h.listeners.get('visibilitychange')?.size, 0);
  assert.equal(h.timers.size, 0);
});

test('normal animation completion clears its fallback timer and visibility listener', () => {
  const h = harness();
  let next;
  h.context.window.requestAnimationFrame = callback => { next = callback; };
  h.api.animateScore();
  next(0);
  next(1500);
  assert.equal(h.timers.size, 0);
  assert.equal(h.listeners.get('visibilitychange')?.size, 0);
});

test('zero score skips animation scheduling and non-finite timestamps finalize safely', () => {
  const h1 = harness();
  let calls = 0;
  h1.context.window.requestAnimationFrame = () => { calls++; };
  h1.state.totalScore.value = 0;
  h1.api.animateScore();
  assert.equal(h1.state.displayScore.value, 0);
  assert.equal(calls, 0);
  assert.equal(h1.timers.size, 0);

  const h2 = harness();
  let next;
  h2.context.window.requestAnimationFrame = callback => { next = callback; return 1; };
  h2.state.totalScore.value = 88;
  h2.api.animateScore();
  next(Number.NaN);
  assert.equal(h2.state.displayScore.value, 88);
  assert.equal(h2.timers.size, 0);
  assert.equal(h2.listeners.get('visibilitychange')?.size, 0);
});

test('IndexedDB upgrade quota errors are not masked by a subsequent open AbortError', async () => {
  const h = harness();
  const m = indexedDBMock(h);
  const pending = h.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  const transaction = m.request.transaction;
  transaction.error = { name: 'QuotaExceededError' };
  if (transaction.onabort) transaction.onabort();
  m.request.error = { name: 'AbortError' };
  m.request.onerror();
  assert.equal((await pending).skipped, true);
  assert.equal(h.timers.size, 0);
});

test('IndexedDB synchronous upgrade quota error survives synchronous onabort and throwing abort', async () => {
  for (const abortThrows of [false, true]) {
    const h = harness();
    const m = indexedDBMock(h);
    m.request.result.createObjectStore = () => ({ put() { throw { name: 'QuotaExceededError' }; } });
    m.request.transaction.abort = () => {
      if (abortThrows) throw new Error('already aborted');
      if (m.request.transaction.onabort) m.request.transaction.onabort();
    };
    const pending = h.api.testIndexedDB();
    m.request.onupgradeneeded({ oldVersion: 0 });
    assert.equal((await pending).skipped, true);
    assert.equal(h.timers.size, 0);
  }
});

test('IndexedDB collision abort exception and read.error fallback settle cleanly', async () => {
  const h1 = harness();
  const m1 = indexedDBMock(h1);
  m1.request.transaction.abort = () => { throw new Error('inactive transaction'); };
  const p1 = h1.api.testIndexedDB();
  m1.request.onupgradeneeded({ oldVersion: 1 });
  assert.equal((await p1).skipped, true);
  assert.equal(h1.timers.size, 0);

  const h2 = harness();
  const m2 = indexedDBMock(h2);
  const p2 = h2.api.testIndexedDB();
  m2.request.onupgradeneeded({ oldVersion: 0 });
  m2.request.onsuccess();
  m2.read.error = { name: 'QuotaExceededError' };
  m2.transaction.onabort();
  assert.equal((await p2).skipped, true);
});

test('IndexedDB cleanup exceptions cannot strand the already-completed probe', async () => {
  const h = harness();
  const m = indexedDBMock(h);
  m.request.result.close = () => { throw new Error('extension blocked close'); };
  const pending = h.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  m.request.onsuccess();
  assert.doesNotThrow(() => m.transaction.oncomplete());
  assert.equal(await pending, true);
  assert.deepEqual(m.calls.deleted, [m.calls.name]);
});

test('image cleanup exceptions cannot strand a successful decode', async () => {
  const h = harness();
  const pending = h.api.testImageDecode('data:image/webp;base64,test');
  h.images[0].removeAttribute = () => { throw new Error('extension blocked cleanup'); };
  assert.doesNotThrow(() => completeImages(h));
  assert.equal(await pending, true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.listeners.get('securitypolicyviolation').size, 0);
});

test('a throwing image source setter cleans up the probe instead of leaking its timer', async () => {
  const h = harness();
  Object.defineProperty(h.context.Image.prototype, 'src', { set() { throw new Error('blocked source'); } });
  const pending = h.api.testImageDecode('data:image/webp;base64,test');
  const result = await pending;
  assert.equal(result.skipped, true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.listeners.get('securitypolicyviolation').size, 0);
});

test('image probe handles data: CSP blockedURI, missing Image and throwing constructor', async () => {
  const h1 = harness();
  const p1 = h1.api.testImageDecode('data:image/webp;base64,test');
  for (const fn of h1.listeners.get('securitypolicyviolation')) {
    fn({ effectiveDirective: 'img-src', blockedURI: 'data:', disposition: 'enforce' });
  }
  assert.equal((await p1).skipped, true);
  assert.equal(h1.timers.size, 0);

  const h2 = harness();
  h2.context.Image = undefined;
  assert.equal(await h2.api.testImageDecode('data:image/webp;base64,test'), false);

  const h3 = harness();
  h3.context.Image = function BlockedImage() { throw new Error('blocked'); };
  assert.equal((await h3.api.testImageDecode('data:image/webp;base64,test')).skipped, true);
  assert.equal(h3.timers.size, 0);
});

test('WebGL fallback tries experimental-webgl even if webgl getContext throws', async () => {
  const h = harness();
  let released = 0;
  h.context.document.createElement = () => ({
    getContext(name) {
      if (name === 'webgl') throw new Error('webgl failed');
      if (name === 'experimental-webgl') return { getExtension: () => ({ loseContext: () => { released++; } }) };
      return null;
    }
  });
  const find = await detect(h);
  assert.equal(find('WebGL 2.0').supported, false);
  assert.equal(find('WebGL 2.0').skipped, false);
  assert.equal(released, 1);
});

test('Popover, CSS, Intl, URL, Speculation Rules and Screen Orientation reject invalid placeholders', async () => {
  const h = harness();
  h.context.HTMLElement.prototype.popover = undefined;
  h.context.window.CSS = { supports: {} };
  h.context.Intl = null;
  h.context.URL = null;
  h.context.HTMLScriptElement.supports = {};
  h.context.screen = { orientation: { type: '', angle: Number.NaN } };
  const find = await detect(h);
  for (const name of ['Popover API', 'CSS Grid', 'Intl.Locale 信息 API',
    'URL.createObjectURL', 'Speculation Rules API', 'Screen Orientation API']) {
    assert.equal(find(name).supported, false, name);
    assert.equal(find(name).skipped, false, name);
  }
  const noop = () => {};
  Object.assign(h.context.HTMLElement.prototype, { showPopover: noop, hidePopover: noop, togglePopover: noop });
  const find2 = await detect(h);
  assert.equal(find2('Popover API').supported, false);
  Object.defineProperty(h.context.HTMLElement.prototype, 'popover', {
    get() { throw new TypeError('Illegal invocation'); }
  });
  const find3 = await detect(h);
  assert.equal(find3('Popover API').supported, true);
});

test('non-callable API placeholders are not reported as usable capabilities', async () => {
  const h = harness();
  Object.assign(h.context.navigator, { share: undefined, getGamepads: null, requestMIDIAccess: {}, clipboard: null });
  h.context.window.showOpenFilePicker = undefined;
  h.context.document.startViewTransition = false;
  const find = await detect(h);
  for (const name of ['Web Share API', 'Gamepad API', 'Web MIDI API', 'Clipboard API',
    'File System Access API', 'View Transitions API']) {
    assert.equal(find(name).supported, false, name);
    assert.equal(find(name).skipped, false, name);
  }
});

test('callable capability checks never invoke permission-sensitive APIs', async () => {
  const h = harness();
  const doNotCall = () => { assert.fail('capability checks must not request permissions'); };
  Object.assign(h.context.navigator, { share: doNotCall, getGamepads: doNotCall,
    requestMIDIAccess: doNotCall, clipboard: { writeText: doNotCall } });
  h.context.window.showOpenFilePicker = doNotCall;
  h.context.document.startViewTransition = doNotCall;
  const find = await detect(h);
  for (const name of ['Web Share API', 'Gamepad API', 'Web MIDI API', 'Clipboard API',
    'File System Access API', 'View Transitions API']) assert.equal(find(name).supported, true, name);
});

const capabilities = require('./fixtures/capabilities.cjs');
const capabilityScope = (h, scope) => scope === 'element'
  ? h.context.HTMLElement.prototype : h.context[scope];

for (const [label, value] of [['undefined', undefined], ['null', null], ['empty object', {}], ['boolean', false]]) {
  test(`remaining capability checks reject ${label} placeholders`, async () => {
    const h = harness();
    for (const item of capabilities) {
      const object = capabilityScope(h, item.scope);
      object[item.property] = value;
      if (item.alternate) object[item.alternate] = value;
    }
    const find = await detect(h);
    for (const item of capabilities) {
      assert.equal(find(item.name).supported, false, item.name);
      assert.equal(find(item.name).skipped, false, item.name);
    }
  });
}

test('callable interfaces are supported without invoking constructors or permission APIs', async () => {
  const h = harness();
  const doNotCall = () => { assert.fail('must not invoke the detected interface'); };
  for (const item of capabilities) {
    const value = item.methods ? Object.fromEntries(item.methods.map(name => [name, doNotCall])) : doNotCall;
    capabilityScope(h, item.scope)[item.property] = value;
  }
  const find = await detect(h);
  for (const item of capabilities) assert.equal(find(item.name).supported, true, item.name);
});

test('partial interface objects cannot pass a required-method check', async () => {
  for (const item of capabilities.filter(item => item.methods)) {
    for (const missing of item.methods) {
      const h = harness();
      capabilityScope(h, item.scope)[item.property] = Object.fromEntries(item.methods.map(name =>
        [name, name === missing ? null : () => { assert.fail('must not call'); }]
      ));
      const find = await detect(h);
      assert.equal(find(item.name).supported, false, `${item.name}.${missing}`);
    }
  }
});

test('working alternative constructors are not masked by truthy invalid primary properties', async () => {
  const h = harness();
  for (const item of capabilities.filter(item => item.alternate)) {
    const object = capabilityScope(h, item.scope);
    object[item.property] = {};
    object[item.alternate] = () => { assert.fail('must not construct'); };
  }
  const find = await detect(h);
  for (const item of capabilities.filter(item => item.alternate)) assert.equal(find(item.name).supported, true, item.name);
});

for (const errorName of ['SecurityError', 'NotAllowedError', 'TypeError']) {
  test(`feature getter ${errorName} is classified without aborting other probes`, async () => {
    const h = harness();
    Object.defineProperty(h.context.navigator, 'clipboard', { get() { throw { name: errorName }; } });
    const find = await detect(h);
    const result = find('Clipboard API');
    assert.equal(result.supported, false);
    assert.equal(result.skipped, errorName !== 'TypeError');
    if (result.skipped) assert.match(result.reason, /安全策略|权限/);
    assert.equal(find('Storage API').supported, true);
    assert.equal(h.state.detectionResults.value.length, 105);
  });
}

test('a denied interface getter is not mistaken for an exposed usable API', async () => {
  const h = harness();
  Object.defineProperty(h.context.navigator, 'serviceWorker', { get() { throw { name: 'SecurityError' }; } });
  const find = await detect(h);
  assert.equal(find('Service Worker').supported, false);
  assert.equal(find('Service Worker').skipped, true);
});

test('blocked document.hidden and visibilitychange registration never fail an otherwise complete detection', () => {
  const h = harness();
  Object.defineProperty(h.context.document, 'hidden', { get() { throw new Error('visibility blocked'); } });
  h.context.document.addEventListener = () => { throw new Error('listener blocked'); };
  let next;
  h.context.window.requestAnimationFrame = callback => { next = callback; return 1; };
  h.state.totalScore.value = 84;
  assert.doesNotThrow(() => h.api.animateScore());
  assert.equal(h.state.displayScore.value, 84);
  next(1000);
  next(2500);
  assert.equal(h.state.displayScore.value, 84);
  assert.equal(h.timers.size, 0);
});

test('image probe ignores malformed securitypolicyviolation events', async () => {
  const h = harness();
  const pending = h.api.testImageDecode('data:image/webp;base64,AAAA');
  const handlers = [...h.listeners.get('securitypolicyviolation')];
  assert.doesNotThrow(() => handlers.forEach(fn => fn(undefined)));
  h.images[0].naturalWidth = h.images[0].naturalHeight = 1;
  h.images[0].onload();
  assert.equal(await pending, true);
});

test('file origins still test exposed secure-context APIs while skipping those needing a site', async () => {
  const h = harness();
  const method = () => { assert.fail('must not invoke detected interfaces'); };
  h.context.location.protocol = 'file:';
  h.context.navigator.serviceWorker = { register: method };
  h.context.window.VideoDecoder = method;
  const find = await detect(h);
  assert.match(find('Service Worker').reason, /file:/);
  assert.equal(find('WebCodecs API').supported, true);
});

test('platform skip rules never mask interfaces that the browser implements', async () => {
  const android = harness();
  const method = () => { assert.fail('must not prompt for permissions'); };
  android.context.navigator.userAgent = 'Mozilla/5.0 (Linux; Android 15) Chrome/158.0 Mobile';
  android.context.navigator.serial = { requestPort: method };
  assert.equal((await detect(android))('Web Serial API').supported, true);
  const ios = harness();
  ios.context.navigator.userAgent = 'iPhone';
  ios.context.navigator.xr = { requestSession: method };
  assert.equal((await detect(ios))('WebXR Device API').supported, true);
  const linux = harness();
  linux.context.navigator.userAgent = 'X11; Linux';
  linux.context.navigator.share = method;
  assert.equal((await detect(linux))('Web Share API').supported, true);
  delete linux.context.navigator.share;
  assert.match((await detect(linux))('Web Share API').reason, /桌面 Linux/);
});

test('working legacy policy introspection is used when the newer interface is blocked', () => {
  const h = harness();
  Object.defineProperty(h.context.document, 'permissionsPolicy', { get() { throw new Error('blocked'); } });
  h.context.document.featurePolicy = { features: () => ['usb'], allowsFeature: () => false };
  assert.match(h.api.getSkipReason({ policy: 'usb' }), /Permissions Policy/);
});

test('media probes reject generic containers and invalid canPlayType responses', async () => {
  const h = harness();
  h.context.document.createElement = () => ({
    canPlayType(type) {
      return ['video/webm', 'audio/x-m4a'].includes(type) ? 'maybe' : 'no';
    }
  });
  const generic = await detect(h);
  assert.equal(generic('支持视频格式 WebM').supported, false);
  assert.equal(generic('支持音频格式 AAC').supported, false);
  h.context.document.createElement = () => ({
    canPlayType: type => /av01|mp4a\.40\.2/.test(type) ? 'probably' : ''
  });
  const specific = await detect(h);
  assert.equal(specific('支持视频格式 WebM').supported, true);
  assert.equal(specific('支持音频格式 AAC').supported, true);
});

test('scrollend is detected at its actual document and element targets', async () => {
  const h = harness();
  h.context.window.onscrollend = null;
  assert.equal((await detect(h))('scrollend 事件').supported, false);
  h.context.document.onscrollend = null;
  assert.equal((await detect(h))('scrollend 事件').supported, true);
  delete h.context.document.onscrollend;
  h.context.window.Element = function Element() {};
  h.context.window.Element.prototype.onscrollend = null;
  assert.equal((await detect(h))('scrollend 事件').supported, true);
});

test('unremovable storage probes are not reported as fully supported', () => {
  const h = harness();
  h.context.window.localStorage.removeItem = () => {};
  assert.match(h.api.testStorage().reason, /未清除网站存储探测键/);
});

test('IndexedDB does not create a probe when deletion is unavailable', async () => {
  const h = harness();
  let calls = 0;
  h.context.window.indexedDB = { open() { calls++; } };
  assert.equal(await h.api.testIndexedDB(), false);
  assert.equal(calls, 0);
});

test('image handler cleanup and an inaccessible rAF getter cannot interrupt detection', async () => {
  const h = harness();
  Object.defineProperty(h.context.window, 'requestAnimationFrame', { get() { throw new Error('blocked'); } });
  const pending = h.mounted();
  for (const image of h.images) {
    Object.defineProperty(image, 'onerror', { set() { throw new Error('cleanup denied'); } });
  }
  completeImages(h);
  await pending;
  h.runTimers(800);
  assert.equal(h.state.isLoading.value, false);
  assert.equal(h.state.detectionError.value, false);
  assert.equal(h.state.displayScore.value, h.state.totalScore.value);
  assert.equal(h.listeners.get('securitypolicyviolation').size, 0);
  assert.equal(h.timers.size, 0);
});

const expandedFeatureNames = ['Object.groupBy() / Map.groupBy()', 'Promise.withResolvers()', 'Promise.try()',
  'Array.fromAsync()', 'Error.isError()', 'CSS @layer', 'CSS 相对颜色', 'CSS transition-behavior', 'CSS 类型化 attr()',
  'AbortSignal.any() / timeout()', 'HTMLDialogElement.requestClose()', 'IntersectionObserver.scrollMargin',
  'Origin Private File System（OPFS）', 'Sanitizer API'];

test('expanded capabilities inspect complete interfaces and CSS syntax without external effects', async () => {
  const h = harness();
  const doNotCall = () => { assert.fail('must not invoke detected APIs or getters'); };
  const ctor = (proto = {}) => Object.assign(function Ctor() { doNotCall(); }, { prototype: proto });
  for (const [name, prop] of [['Object', 'groupBy'], ['Map', 'groupBy'], ['Array', 'fromAsync'], ['Error', 'isError']]) {
    const intrinsic = vm.runInNewContext(name);
    h.context[name] = Object.assign(ctor(), { [prop]: doNotCall });
    // The app may need other static methods on these intrinsics for unrelated work.
    Object.setPrototypeOf(h.context[name], intrinsic);
  }
  const observer = ctor();
  Object.defineProperty(observer.prototype, 'scrollMargin', { get: doNotCall });
  Object.assign(h.context.window, {
    Promise: Object.assign(ctor(), { withResolvers: doNotCall, try: doNotCall }),
    CSSLayerBlockRule: ctor(), CSSLayerStatementRule: ctor(),
    AbortSignal: Object.assign(ctor(), { any: doNotCall, timeout: doNotCall }),
    HTMLDialogElement: ctor({ requestClose: doNotCall }), IntersectionObserver: observer,
    Sanitizer: ctor(), Element: ctor({ setHTML: doNotCall })
  });
  h.context.navigator.storage = { getDirectory: doNotCall };
  const cssQueries = [];
  h.context.window.CSS.supports = (...args) => { cssQueries.push(args); return true; };
  const find = await detect(h);
  for (const name of expandedFeatureNames) {
    assert.equal(find(name).supported, true, name);
    assert.equal(find(name).skipped, false, name);
  }
  assert.ok(cssQueries.some(([prop, value]) => prop === 'width' && value.startsWith('attr(data-width type(')));
});

test('expanded probes reject partial interfaces, old CSS attr() and fake observers', async () => {
  const h = harness();
  const w = h.context.window;
  h.context.Object = Object.assign(Object.create(Object), { groupBy: () => {} });
  h.context.Map = function Map() {};
  h.context.Array = Object.assign(Object.create(Array), { fromAsync: {} });
  h.context.Error = { isError: null };
  w.Promise = { try: null, withResolvers: {} };
  w.CSSLayerBlockRule = function CSSLayerBlockRule() {};
  w.AbortSignal = Object.assign(function AbortSignal() {}, { any: () => {} });
  w.HTMLDialogElement = { requestClose: () => {} };
  w.IntersectionObserver = function IntersectionObserver() {};
  w.IntersectionObserver.prototype.scrollMargin = undefined;
  w.Sanitizer = function Sanitizer() {};
  w.Element = function Element() {};
  h.context.navigator.storage = { getDirectory: {} };
  w.CSS.supports = (property, value) => property === 'content' && value.startsWith('attr(');
  const find = await detect(h);
  for (const name of expandedFeatureNames) assert.equal(find(name).supported, false, name);
});

test('OPFS requires a secure site origin and never opens the directory', async () => {
  const h = harness();
  h.context.navigator.storage = { getDirectory() { assert.fail('must not open a directory'); } };
  const name = 'Origin Private File System（OPFS）';
  h.context.window.isSecureContext = false;
  assert.match((await detect(h))(name).reason, /安全上下文/);
  h.context.window.isSecureContext = true;
  h.context.location.protocol = 'file:';
  assert.match((await detect(h))(name).reason, /file:/);
  h.context.location.protocol = 'http:';
  assert.equal((await detect(h))(name).supported, true);
});

test('missing mount root throws immediately and post-mount render failure triggers startup fallback', async () => {
  const h = harness();
  const calls = [];
  h.context.window.browserCheckerStartup = {
    mounted() { calls.push('mounted'); },
    fail() { calls.push('fail'); },
    complete() { calls.push('complete'); }
  };
  const pending = h.mounted();
  completeImages(h);
  await pending;
  await Promise.resolve();
  assert.deepEqual(calls, ['complete']);

  const h2 = harness();
  const calls2 = [];
  h2.context.window.browserCheckerStartup = {
    mounted() { calls2.push('mounted'); },
    fail() { calls2.push('fail'); },
    complete() { calls2.push('complete'); }
  };
  assert.throws(() => h2.context.appConfig.errorHandler(new Error('results render failed')));
  const pending2 = h2.mounted();
  completeImages(h2);
  await pending2;
  await Promise.resolve();
  assert.deepEqual(calls2, ['fail']);

  assert.throws(() => vm.runInNewContext(source, {
    Vue: h.context.Vue,
    window: { browserCheckerRender() {} },
    document: { getElementById: () => null }
  }), /缺少应用挂载节点/);
});

test('non-constructor intrinsics and undefined prototype descriptors are rejected', async () => {
  const h = harness();
  const w = h.context.window;
  h.context.Math = Object.assign(Object.create(Math), { sumPrecise: {}, f16round: null });
  h.context.Map = Object.assign(function Map() {}, { groupBy: () => {} });
  h.context.Object = Object.assign(Object.create(Object), { groupBy: () => {} });
  h.context.Array = Object.assign(Object.create(Array), { fromAsync: () => {} });
  h.context.Error = Object.assign(Object.create(Error), { isError: () => {} });
  w.Promise = { withResolvers: () => {}, try: () => {} };
  w.HTMLTemplateElement = Object.assign(function HTMLTemplateElement() {}, { prototype: { shadowRootMode: undefined } });
  w.HTMLButtonElement = Object.assign(function HTMLButtonElement() {}, { prototype: { commandForElement: undefined } });
  w.CommandEvent = function CommandEvent() {};
  w.Sanitizer = function Sanitizer() {};
  w.Element = { prototype: { setHTMLUnsafe: () => {}, moveBefore: () => {}, setHTML: () => {}, onscrollend: null } };
  h.context.document.onscrollend = undefined;
  const find = await detect(h);
  for (const name of ['Math.sumPrecise()', 'Float16Array', 'Object.groupBy() / Map.groupBy()',
    'Promise.withResolvers()', 'Promise.try()', 'Array.fromAsync()', 'Error.isError()',
    '声明式 Shadow DOM / setHTMLUnsafe()', 'Invoker Commands（commandfor）',
    'Element.moveBefore()', 'scrollend 事件', 'Sanitizer API']) {
    assert.equal(find(name).supported, false, name);
  }
});

test('storage cleanup removes probe keys when post-write getItem throws and IndexedDB guards async getters', async () => {
  const h = harness();
  const s = h.context.window.localStorage;
  const set = s.setItem;
  let reads = 0;
  s.getItem = () => {
    if (++reads === 1) return null;
    throw { name: 'SecurityError' };
  };
  s.setItem = (key, value) => set(key, value);
  assert.equal(h.api.testStorage().skipped, true);
  assert.equal(s.values.size, 0);

  const h2 = harness();
  const m = indexedDBMock(h2);
  Object.defineProperty(m.request, 'result', { get() { throw { name: 'SecurityError' }; } });
  const pending = h2.api.testIndexedDB();
  m.request.onupgradeneeded({ oldVersion: 0 });
  assert.equal((await pending).skipped, true);
  assert.equal(h2.timers.size, 0);

  const h3 = harness();
  const m3 = indexedDBMock(h3);
  const pending3 = h3.api.testIndexedDB();
  m3.request.onupgradeneeded({ oldVersion: 0 });
  m3.request.onsuccess();
  m3.read.error = { name: 'QuotaExceededError' };
  m3.read.onerror();
  assert.equal((await pending3).skipped, true);
  assert.equal(h3.timers.size, 0);
});

test('denied WebGL 2 is skipped even when WebGL 1 is available', async () => {
  for (const name of ['SecurityError', 'NotAllowedError', 'TypeError']) {
    const h = harness();
    const attempts = [];
    h.context.document.createElement = () => ({
      getContext(type) {
        attempts.push(type);
        if (type === 'webgl2') throw { name };
        return { getExtension: () => null };
      }
    });
    const find = await detect(h);
    const result = find('WebGL 2.0');
    assert.equal(result.supported, false);
    assert.equal(result.skipped, name !== 'TypeError', name);
    assert.deepEqual(attempts, name === 'TypeError' ? ['webgl2', 'webgl'] : ['webgl2']);
  }
});

test('CSS and script support queries require a boolean true', async () => {
  for (const value of ['false', {}, 1, true]) {
    const h = harness();
    h.context.window.CSS.supports = h.context.HTMLScriptElement.supports = () => value;
    const find = await detect(h);
    for (const name of ['CSS Grid', 'CSS :has() 选择器', 'Import Maps', 'Speculation Rules API']) {
      assert.equal(find(name).supported, value === true, name);
    }
  }
});

test('policy names are enumerated once per detection but decisions remain feature-specific', async () => {
  const h = harness();
  let calls = 0;
  let names = ['usb', 'payment'];
  h.context.document.permissionsPolicy = {
    features() { calls++; return names; },
    allowsFeature: name => name !== 'usb'
  };
  const first = await detect(h);
  assert.equal(first('WebUSB').skipped, true);
  assert.equal(first('Payment Request API').skipped, false);
  assert.equal(calls, 1);
  names = [];
  const second = await detect(h);
  assert.equal(second('WebUSB').skipped, false);
  assert.equal(calls, 2);
});
