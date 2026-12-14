const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { inflateRawSync } = require('node:zlib');
const { parseHTML } = require('linkedom');
const docx = require('docx');

const root = path.resolve(__dirname, '..');
const popupSource = fs.readFileSync(path.join(root, 'popup/popup.js'), 'utf8');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5mQAAAAASUVORK5CYII=';
const quietConsole = { log() {}, warn() {}, error() {} };

function loadPopup({ url = 'https://changjiang.yuketang.cn/v2/web/studentCards/12/34', format = 'docx', fetch } = {}) {
  const { window } = parseHTML(fs.readFileSync(path.join(root, 'popup/popup.html'), 'utf8'));
  const location = new URL(url);
  const blobs = [];
  const messages = [];
  class TestURL extends URL {
    static createObjectURL(blob) { blobs.push(blob); return 'blob:export-test'; }
    static revokeObjectURL() {}
  }
  const sandbox = {
    window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node,
    location, URL: TestURL, URLSearchParams, Blob, AbortController,
    console: quietConsole, fetch,
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout() {}, setInterval, clearInterval,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    performance: { getEntriesByType: () => [] },
    chrome: {
      tabs: { query: async () => [{ id: 1, url }], sendMessage: async () => ({ success: false }) },
      runtime: { getURL: (name) => `chrome-extension://test/${name}`, sendMessage: async (message) => { messages.push(message); return { success: true }; } },
      scripting: { executeScript: async ({ func, args = [] }) => func ? [{ result: await func(...args) }] : [] }
    }
  };
  window.location = location;
  window.fontDecryptor = { isReady: () => true, decrypt: (text) => text, _buildDynamicMapping: async () => new Map() };
  const context = vm.createContext(sandbox);
  vm.runInContext(popupSource, context, { filename: 'popup.js' });
  context.getSelectedExportFormat = () => format;
  return { context, document: window.document, window, blobs, messages };
}

function loadGenerator(overrides = {}) {
  const source = fs.readFileSync(path.join(root, 'src/docx-generator.js'), 'utf8')
    .replace(/^import \{([^}]+)\} from 'docx';/, 'const {$1} = docx;')
    .replace('export default class DocxGenerator', 'class DocxGenerator');
  const context = vm.createContext({ docx, console: quietConsole, fetch: globalThis.fetch, AbortController, setTimeout, clearTimeout, ...overrides });
  vm.runInContext(`${source}\nglobalThis.Generator = DocxGenerator;`, context);
  return new context.Generator();
}

function unzipText(buffer, wantedName) {
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const compression = buffer.readUInt16LE(offset + 8);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const start = offset + 30 + nameLength + extraLength;
    if (name === wantedName) {
      const data = buffer.subarray(start, start + size);
      return (compression === 8 ? inflateRawSync(data) : data).toString('utf8');
    }
    offset = start + size;
  }
  throw new Error(`ZIP entry missing: ${wantedName}`);
}

async function wordXml(question) {
  const generator = loadGenerator();
  const document = await generator.generate({ title: '回归试卷', questions: [{ number: 1, type: '单选题', title: '测试题干', options: [], ...question }] });
  return unzipText(await docx.Packer.toBuffer(document), 'word/document.xml');
}

function shape(text) {
  return { Paragraphs: [{ Lines: [{ Texts: [{ Text: text }] }] }] };
}

function cardsResponse(slides) {
  return async () => ({ ok: true, json: async () => ({ data: { Title: '习题集', Slides: slides } }) });
}

async function htmlExport(question) {
  const state = loadPopup();
  await state.context.downloadQuizHTML({ title: '回归试卷', questions: [{ number: 1, type: '单选题', title: '测试题干', options: [], ...question }] });
  return state.blobs[0].text();
}

test('studentCards honors the selected Word format', async () => {
  const state = loadPopup({ fetch: cardsResponse([{ Problem: { ProblemID: 1 }, ProblemBodys: [shape('题干')] }]) });
  await state.context.handlePlatformExtract('yuketang');
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].action, 'generateDocx');
  assert.equal(state.blobs.length, 0);
});

test('studentCards preserves every text block in a question', async () => {
  const state = loadPopup({ fetch: cardsResponse([{ Problem: { ProblemID: 1 }, ProblemBodys: [shape('第一段题干'), shape('第二段条件')] }]) });
  const result = await state.context.extractYuketangCards(1, state.context.location.href);
  assert.equal(result.success, true);
  assert.match(result.data.questions[0].title, /第一段题干[\s\S]*第二段条件/);
});

test('studentCards rejects an empty question set', async () => {
  const state = loadPopup({ fetch: cardsResponse([]) });
  const result = await state.context.extractYuketangCards(1, state.context.location.href);
  assert.equal(result.success, false);
  assert.match(result.error, /题目/);
});

test('Word preserves ordinary options on a written question', async () => {
  const xml = await wordXml({ type: '填空题', options: [{ label: 'A', text: '不能丢失的选项' }] });
  assert.ok(xml.includes('不能丢失的选项'), 'missing ordinary options');
});

test('Word preserves my answer when no standard answer is available', async () => {
  assert.ok((await wordXml({ myAnswer: '我的独立答案', answer: '' })).includes('我的独立答案'), 'missing my answer');
});

test('Word uses the available correct answer on choice questions', async () => {
  assert.ok((await wordXml({ correctAnswer: '可见标准答案', answer: '' })).includes('可见标准答案'), 'missing correct answer');
});

test('Word preserves zero answer and zero score', async () => {
  const xml = await wordXml({ type: '填空题', score: 0, myAnswer: 0, correctAnswer: 0, answer: 0 });
  assert.ok(xml.includes('得分：0'), 'missing zero score');
  assert.ok(/<w:t[^>]*>0<\/w:t>/.test(xml), 'missing zero answer');
});

test('Word preserves images in my answer and analysis', async () => {
  const xml = await wordXml({ myAnswerImages: [{ src: png, alt: '我的答案图片' }], analysisImages: [{ src: png, alt: '解析图片' }] });
  assert.ok(xml.includes('我的答案图片'), 'missing my-answer image');
  assert.ok(xml.includes('解析图片'), 'missing analysis image');
});

test('Word preserves written-answer image-only sections', async () => {
  const xml = await wordXml({ type: '简答题', myAnswerImages: [{ src: png, alt: '主观作答图片' }], analysisImages: [{ src: png, alt: '主观解析图片' }] });
  assert.ok(xml.includes('主观作答图片'), 'missing written my-answer image');
  assert.ok(xml.includes('主观解析图片'), 'missing written analysis image');
});

test('HTML preserves numeric zero and answer/analysis image-only sections', async () => {
  const html = await htmlExport({ myAnswer: 0, correctAnswer: 0, myAnswerImages: [{ src: png, alt: '作答配图' }], analysisImages: [{ src: png, alt: '解析配图' }] });
  assert.ok(/我的答案：[\s\S]*?0/.test(html), 'missing HTML zero answer');
  assert.ok(/正确答案：[\s\S]*?0/.test(html), 'missing HTML zero correct answer');
  assert.ok(html.includes('作答配图'), 'missing HTML my-answer image');
  assert.ok(html.includes('解析配图'), 'missing HTML analysis image');
});

test('HTML renders an image only once when rich HTML already contains it', async () => {
  const html = await htmlExport({ titleHtml: `<p>图题<img src="${png}"></p>`, titleImages: [{ src: png }] });
  const { document } = parseHTML(html);
  assert.equal(document.querySelectorAll('.stem img').length, 1);
});

test('HTML retains grouped options and escapes metadata', async () => {
  const html = await htmlExport({ type: '<img src=x onerror=alert(1)>', optionGroups: [{ number: '(1)', options: [{ label: 'A', text: '分组选项' }] }] });
  const { document } = parseHTML(html);
  assert.match(document.querySelector('.group').textContent, /分组选项/);
  assert.ok(!document.querySelector('.qtype img'), 'question type must be escaped');
});

function lmsState(problems, font = '') {
  return loadPopup({
    url: 'https://changjiang.yuketang.cn/v2/web/ai-workspace/lms-graph/12/exercise/34',
    fetch: async (url) => ({ ok: true, json: async () => url.includes('leaf_info') ? { data: { name: '作业', leaf_type_id: 34 } } : { data: { problems, font } } })
  });
}

test('AI workspace API keeps image-only questions', async () => {
  const state = lmsState([{ content: { TypeText: '简答题', Body: '<img src="/stem.png">' } }]);
  const result = await state.context.extractYuketangLmsGraphExercise(1, state.context.location.href);
  assert.equal(result.success, true);
  assert.equal(result.data.totalCount, 1);
  assert.equal(result.data.questions[0].titleImages[0].src, 'https://changjiang.yuketang.cn/stem.png');
});

test('AI workspace API preserves zero answers and analysis images', async () => {
  const state = lmsState([{ content: { Body: '题干', Analysis: '<img src="/analysis.png">' }, user: { answer: 0, my_answer: 0 } }]);
  const result = await state.context.extractYuketangLmsGraphExercise(1, state.context.location.href);
  assert.equal(result.data.questions[0].answer, '0');
  assert.equal(result.data.questions[0].myAnswer, '0');
  assert.equal(result.data.questions[0].analysisImages[0].src, 'https://changjiang.yuketang.cn/analysis.png');
});

test('AI workspace exports submitted subjective work with its collapsed analysis by question number', async () => {
  const state = lmsState([
    { content: { TypeText: '主观题', Body: '第一题题干' }, user: { my_answer: [{ content: '接口中的作答' }], my_score: '-1.00' } },
    { content: { TypeText: '主观题', Body: '第二题题干' }, user: { my_answer: [{ content: '接口中的作答' }], my_score: 0 } }
  ]);
  const frameUrl = new URL('/v2/web/iframe-exercise/12/34', state.context.location.href);
  const baseScript = state.context.chrome.scripting.executeScript;
  Object.defineProperty(state.window.HTMLElement.prototype, 'offsetParent', {
    configurable: true, get() { return this.parentElement; }
  });
  state.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 600, height: 200 });
  state.context.getComputedStyle = (node) => ({ display: node.style.display || 'block', visibility: 'visible', opacity: '1' });
  state.document.body.insertAdjacentHTML('beforeend', `<div class="list-inline">
    <div class="subject-item J_order" data-order="1">1</div>
    <div class="subject-item J_order active" data-order="2">2</div>
    </div><main id="homework-frame"></main>`);
  const buttons = Array.from(state.document.querySelectorAll('.J_order'));
  const work = state.document.querySelector('#homework-frame');
  const showQuestion = (number) => {
    work.innerHTML = `<div class="subject-item">
      <div class="item-type">${number}.主观题 <span>(10分)</span></div>
      <div class="item-body"><div class="subject-answer-container">
        <div class="problem-body">页面题干</div>
        <div class="subjective-remark"><div class="problem-open-remark">${number === 1 ? '未批改' : '0分'}</div><div class="problem-explain__analysis">
          <div class="problem-explain__analysis-header">答案解析<div class="problem-explain__toggle">展开</div></div>
          <div class="problem-explain__analysis-content" style="display:none"><p>第${number}题的解析正文</p><img src="${png}" alt="解析配图"></div>
          <div class="problem-explain__analysis-footer"><button>收起</button></div>
        </div></div>
        <div class="subject-edit-container">我的答案<div class="my-answer-content">第${number}题的完整作答<img src="${png}" alt="作答配图"></div></div>
      </div></div>
    </div>`;
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      buttons.forEach((item) => item.classList.toggle('active', item === button));
      showQuestion(Number(button.dataset.order));
    });
  }
  showQuestion(2);
  state.context.chrome.scripting.executeScript = async (options) => {
    if (!options.target.allFrames) return baseScript(options);
    const oldLocation = state.context.location;
    try {
      state.context.location = frameUrl;
      return await baseScript(options);
    } finally {
      state.context.location = oldLocation;
    }
  };

  await state.context.handlePlatformExtract('yuketang');
  assert.equal(state.messages[0].data.totalCount, 2);
  assert.equal(state.document.querySelector('.J_order.active').dataset.order, '2');
  assert.equal(work.querySelector('.problem-explain__analysis-content').style.display, 'none');
  const questions = state.messages[0].data.questions;
  assert.equal(questions[0].score, null);
  assert.equal(questions[1].score, 0);
  assert.deepEqual(Array.from(questions, ({ title, myAnswer, analysis }) => [title, myAnswer, analysis]), [
    ['第一题题干', '第1题的完整作答', '第1题的解析正文'],
    ['第二题题干', '第2题的完整作答', '第2题的解析正文']
  ]);
  const xml = await wordXml(questions[0]);
  const html = parseHTML(await htmlExport(questions[0])).document;
  for (const text of ['第1题的完整作答', '第1题的解析正文', '作答配图', '解析配图']) assert.ok(xml.includes(text));
  assert.match(html.querySelector('.mine').textContent, /第1题的完整作答/);
  assert.match(html.querySelector('.analysis').textContent, /第1题的解析正文/);
  assert.equal(html.querySelector('.analysis img').alt, '解析配图');
  assert.doesNotMatch(html.querySelector('.analysis').textContent, /展开|收起/);
});

function reviewedExercise({ missing = false, stalled = false, wrongFrame = false } = {}) {
  const types = ['单选题', '多选题', '判断题'];
  const state = lmsState(types.map((type, i) => ({
    content: { TypeText: type, Body: '原题' + (i + 1), Options: i === 2
      ? [{ key: 'true', value: '正确' }, { key: 'false', value: '错误' }]
      : [{ key: 'A', value: '甲' }, { key: 'B', value: '乙' }, { key: 'C', value: '丙' }] },
    user: { my_answer: '旧作答', answer: '旧答案' }
  })));
  const { document, window, context } = state;
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', {
    configurable: true, get() { return this.parentElement; }
  });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 420, height: 100 });
  document.body.insertAdjacentHTML('beforeend', '<nav id="card-nav"></nav><main id="card-body"></main>');
  const main = document.querySelector('#card-body');
  const show = (number) => {
    document.querySelector('#card-nav').innerHTML = (missing ? [1, 2] : [1, 2, 3]).map(n =>
      `<div data-order="${n}" class="subject-item J_order ${number === n ? 'active' : ''}">${n}<i>标记</i></div>`).join('');
    document.querySelectorAll('.J_order').forEach(btn => btn.addEventListener('click', () => {
      if (!stalled || btn.dataset.order !== '3') show(Number(btn.dataset.order));
    }));
    const values = number === 3 ? ['true', 'false'] : ['A', 'B', 'C'];
    const checked = [['A'], ['B', 'C'], ['true']][number - 1];
    main.innerHTML = `<div class="subject-item">
      <div class="item-type">${number}.${types[number - 1]} (1分)</div>
      <div class="item-body"><div class="problem-body">字体编码</div>
        ${values.map(value => `<label class="el-${number === 2 ? 'checkbox' : 'radio'} ${checked.includes(value) ? 'is-checked' : ''}">
          <input disabled value="${value}"></label>`).join('')}
      </div>
      <div class="problem-remark"><div class="problem-grade">本题得分：0 不懂</div>
        <div>正确答案： ${['A', 'AC (少选不得分)', '错误'][number - 1]}</div>
        ${number === 3 ? '' : '<div class="problem-remark--more">查看解析</div>'}
      </div></div>`;
    const more = main.querySelector('.problem-remark--more');
    more?.addEventListener('click', () => {
      more.textContent = '收起解析';
      more.insertAdjacentHTML('afterend', `<div class="problem-remark--content">${number === 1
        ? '第一题解释' : `<img src="${png}" alt="公式">`}</div>`);
    });
  };
  show(2);
  const run = context.chrome.scripting.executeScript;
  context.chrome.scripting.executeScript = async (options) => {
    if (!options.target.allFrames) return run(options);
    const original = context.location;
    context.location = new URL('/v2/web/iframe-exercise/12/' + (wrongFrame ? '56' : '34'), original);
    try { return await run(options); } finally { context.location = original; }
  };
  return state;
}

test('reviewed paged choices restore navigation and export selected, correct and lazy review fields', async () => {
  const { context, document, messages } = reviewedExercise();
  await context.handlePlatformExtract('yuketang');
  const questions = messages[0].data.questions;
  assert.equal(document.querySelector('.J_order.active').dataset.order, '2');
  assert.equal(document.querySelector('.problem-remark--more').textContent, '查看解析');
  assert.deepEqual(Array.from(questions, q => [q.title, q.myAnswer, q.correctAnswer, q.analysis]), [
    ['原题1', 'A', 'A', '第一题解释'], ['原题2', 'B、C', 'A、C', ''], ['原题3', '正确', '错误', '']
  ]);
  const xml = await wordXml(questions[0]);
  assert.match(xml, /我的答案: .*?>A<.*?答案: .*?>A<.*?第一题解释/s);
  assert.match(await wordXml(questions[1]), /解析:.*?公式/s);
  const html = parseHTML(await htmlExport(questions[2])).document;
  assert.equal(html.querySelector('.mine').textContent, '我的答案：正确');
  assert.equal(html.querySelector('.ans').textContent, '正确答案：错误');
  assert.equal(html.querySelector('.opt.correct .lbl').textContent, 'B');
  assert.equal(html.querySelector('.analysis'), null);
});

test('paged review stops on missing or stalled questions and ignores other exercise frames', async () => {
  for (const scenario of [{ missing: true }, { stalled: true }, { wrongFrame: true }]) {
    const { context, document } = reviewedExercise(scenario);
    const result = await context.extractYuketangLmsGraphExercise(1, context.location.href);
    if (scenario.wrongFrame) {
      assert.equal(result.data.questions[0].myAnswer, '旧作答');
    } else {
      assert.equal(result.success, false);
      assert.match(result.error, /答题卡|第 3 题/);
    }
    assert.equal(document.querySelector('.J_order.active').dataset.order, '2');
  }
});

test('public Rain Classroom image requests omit credentials without changing other hosts', async () => {
  const credentials = [];
  const generator = loadGenerator({ fetch: async (_, options) => {
    credentials.push(options.credentials);
    return { ok: false };
  } });
  await generator.fetchImageData('https://rain-oplat.xuetangx.com/ue_i/formula.gif');
  await generator.fetchImageData('https://example.invalid/diagram.png');
  assert.deepEqual(credentials, ['omit', 'include']);
});

test('Rain Classroom glyph table distinguishes 术 from 大 and 予 from 了', () => {
  const table = require('../lib/yuketang-glyph-hash-map.json');
  assert.equal(String.fromCodePoint(...[607584607, 702510338, 69034083, 3168245733].map(k => table[k])), '术大予了');
});

test('AI workspace decryption preserves nested images and does not decode twice', async () => {
  const state = lmsState([{ content: { Body: '<span class="xuetangx-com-encrypted-font">甲<span class="xuetangx-com-encrypted-font">甲</span><img src="/inside.png"></span>' } }], '/current.ttf');
  state.window.fontDecryptor._buildDynamicMapping = async () => new Map([['甲', '乙'], ['乙', '丙']]);
  const result = await state.context.extractYuketangLmsGraphExercise(1, state.context.location.href);
  assert.equal(result.data.questions[0].title, '乙乙');
  assert.match(result.data.questions[0].titleHtml, /inside.png/);
  assert.doesNotMatch(result.data.questions[0].titleHtml, /xuetangx-com-encrypted-font/);
});

test('AI workspace decodes only encrypted runs using the current exercise font', async () => {
  const state = lmsState([{ content: { Body: '普通甲<span class="xuetangx-com-encrypted-font">甲<i style="font-family:serif">甲</i></span>' } }], '/current.ttf');
  state.window.fontDecryptor._buildDynamicMapping = async () => new Map([['甲', '乙'], ['乙', '丙']]);
  const result = await state.context.extractYuketangLmsGraphExercise(1, state.context.location.href);
  assert.equal(result.data.questions[0].title, '普通甲乙甲');
});

test('AI workspace fails when its encrypted font is missing or only partially recognized', async () => {
  for (const map of [null, Object.assign(new Map([['甲', '乙']]), { unresolvedCharacters: new Set(['丙']) })]) {
    const state = lmsState([{ content: { Body: '<span class="xuetangx-com-encrypted-font">丙</span>' } }], '/current.ttf');
    state.window.fontDecryptor._buildDynamicMapping = async () => map;
    state.window.fontDecryptor.decrypt = () => '错误的其他字体';
    const result = await state.context.extractYuketangLmsGraphExercise(1, state.context.location.href);
    assert.equal(result.success, false);
    assert.equal(result.fatal, true);
    assert.match(result.error, /字体/);
  }
});

test('Word retains a fallback URL if an image cannot be downloaded', async () => {
  const generator = loadGenerator();
  generator.fetchImageData = async () => null;
  const document = await generator.generate({ title: '失效图片', questions: [{ number: 1, type: '单选题', title: '图题', titleImages: [{ src: 'https://example.invalid/image.png' }] }] });
  const xml = unzipText(await docx.Packer.toBuffer(document), 'word/document.xml');
  assert.match(xml, /图片加载失败/);
  assert.match(xml, /https:\/\/example.invalid\/image.png/);
});

function aiDomState({ sameText = false, stalled = false, selectedOnly = false } = {}) {
  const state = loadPopup({ url: 'https://changjiang.yuketang.cn/v2/web/iframe-exercise/12', fetch: async () => ({ ok: true, json: async () => ({ map: {} }) }) });
  Object.defineProperty(state.window.HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentElement; } });
  state.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 600, height: 200 });
  const panel = (number) => `<section class="question-main" data-question-id="${number}"><div class="question-title">${sameText ? '相同题干' : `第${number}道题干`}</div><div class="option-item selected">A. 可见选项一</div><div class="option-item">B. 可见选项二</div>${selectedOnly ? '' : '<div class="correct-answer">正确答案：B</div>'}</section>`;
  state.document.body.innerHTML = `<button class="subject-item J_order active" data-order="1">1</button><button class="subject-item J_order" data-order="2">2</button>${panel(1)}`;
  for (const button of state.document.querySelectorAll('[data-order]')) {
    button.addEventListener('click', () => {
      state.document.querySelectorAll('[data-order]').forEach((item) => item.classList.remove('active'));
      button.classList.add('active');
      if (!stalled) state.document.querySelector('.question-main').outerHTML = panel(Number(button.dataset.order));
    });
  }
  return state;
}

test('AI navigation retains separate question IDs with identical text', async () => {
  const state = aiDomState({ sameText: true });
  const results = await state.context.runYuketangAiExerciseExtractorInAllFrames(1);
  assert.equal(results[0].result.success, true);
  assert.equal(results[0].result.data.totalCount, 2);
});

test('AI navigation reports stalled/incomplete traversal instead of partial success', async () => {
  const state = aiDomState({ stalled: true });
  const results = await state.context.runYuketangAiExerciseExtractorInAllFrames(1);
  assert.equal(results[0].result.success, false);
  assert.match(results[0].result.error, /完整|加载|切换/);
});

test('AI selected options are my answer, not an invented correct answer', async () => {
  const state = aiDomState({ selectedOnly: true });
  const results = await state.context.runYuketangAiExerciseExtractorInAllFrames(1);
  const question = results[0].result.data.questions[0];
  assert.ok(!question.answer, 'selected option must not become correct answer');
  assert.match(question.myAnswer, /A/);
});

test('all-frame extraction waits for a font map that finishes after three seconds', async () => {
  const state = loadPopup();
  let elapsed = 0;
  let parsedAt = -1;
  const intervals = new Map();
  const timeouts = new Map();
  let id = 0;
  state.context.setInterval = (callback) => { intervals.set(++id, callback); return id; };
  state.context.clearInterval = (timer) => intervals.delete(timer);
  state.context.setTimeout = (callback, delay) => { timeouts.set(++id, { callback, deadline: elapsed + delay }); return id; };
  state.context.clearTimeout = (timer) => timeouts.delete(timer);
  state.window.fontDecryptor.isReady = () => elapsed >= 4000;
  state.window.QuestionExportParser = class {
    findQuestions() { return [{}]; }
    parseQuestion() { parsedAt = elapsed; return { title: '题目' }; }
    extractPageTitle() { return '字体测试'; }
  };
  const pending = state.context.runExtractorInAllFrames(1);
  for (elapsed = 100; elapsed <= 5000; elapsed += 100) {
    [...intervals.values()].forEach((callback) => callback());
    for (const [timer, item] of timeouts) {
      if (item.deadline <= elapsed) { timeouts.delete(timer); item.callback(); }
    }
    await Promise.resolve();
  }
  await pending;
  assert.ok(parsedAt >= 4000, `parser ran prematurely at ${parsedAt}ms`);
});

function loadParser(html, url = 'https://mooc1.chaoxing.com/work/view') {
  const state = loadPopup({ url });
  state.document.body.innerHTML = html;
  vm.runInContext(fs.readFileSync(path.join(root, 'content/parser.js'), 'utf8'), state.context);
  return { ...state, parser: new state.window.QuestionExportParser() };
}

test('the Rain Classroom button exports all exam result rows with submitted answers', async () => {
  const url = 'https://examination.xuetangx.com/result/12345?isFrom=2';
  const rows = Array.from({ length: 12 }, (_, index) => `<div class="subject-item"><div class="result_item">
    <div class="item-type">${index + 1}.单选题 <span>(1分)</span></div>
    <div class="item-body"><h4 class="exam-font"><p>第${index + 1}道题要求选择错误的说法。</p></h4>
    <ul class="list-unstyled-radio exam-font"><li><label role="radio" aria-disabled="true">
      <input type="radio" disabled value="B"><span class="radioInput">A</span><span class="radioText"><p>选项甲</p></span>
    </label></li><li><label role="radio" aria-disabled="true" aria-checked="true" class="is-checked">
      <input type="radio" disabled value="A"><span class="radioInput">B</span><span class="radioText"><p>选项乙</p></span>
    </label></li></ul></div></div></div>`).join('');
  const state = loadParser(`<div class="header-title">样例考试</div><div class="exam-main--content">${rows}</div>`, url);
  state.document.body.insertAdjacentHTML('beforeend', '<div id="status"></div><div id="result"></div>');
  const injections = [];
  let contentListener;
  state.context.chrome.tabs.sendMessage = async (_tabId, message) => {
    if (!contentListener) throw new Error('Receiving end does not exist');
    return new Promise((resolve) => contentListener(message, {}, resolve));
  };
  state.context.chrome.scripting.executeScript = async (details) => {
    injections.push(details);
    state.context.chrome.runtime.onMessage = { addListener: (listener) => { contentListener = listener; } };
    vm.runInContext(fs.readFileSync(path.join(root, 'content/content.js'), 'utf8'), state.context);
  };

  await state.context.handlePlatformExtract('yuketang');
  assert.equal(injections.length, 1);
  assert.equal(injections[0].target.allFrames, false);
  assert.ok(injections[0].files.includes('content/parser.js'));
  assert.equal(state.messages[0].action, 'generateDocx');
  const data = state.messages[0].data;
  assert.equal(data.title, '样例考试');
  assert.equal(data.platform, 'yuketang');
  assert.equal(data.totalCount, 12);
  assert.equal(data.questions[11].number, 12);
  for (const question of data.questions) {
    assert.equal(question.type, '单选题');
    assert.equal(question.title, `第${question.number}道题要求选择错误的说法。`);
    assert.deepEqual(Array.from(question.options, ({ label, text }) => [label, text]), [['A', '选项甲'], ['B', '选项乙']]);
    assert.equal(question.myAnswer, 'B');
    assert.equal(question.correctAnswer, null);
    assert.equal(question.score, null);
  }

  state.context.getSelectedExportFormat = () => 'html';
  await state.context.handlePlatformExtract('yuketang');
  assert.equal(injections.length, 1);
  const html = parseHTML(await state.blobs[0].text()).document;
  assert.equal(html.querySelectorAll('.q').length, 12);
  assert.match(html.querySelector('.mine').textContent, /我的答案：B/);
  assert.equal(html.querySelectorAll('.ans, .opt.correct').length, 0);
  const xml = await wordXml(data.questions[0]);
  assert.match(xml, /我的答案:/);
  assert.doesNotMatch(xml, />\s*答案:/);

  for (const unsupported of ['https://examination.xuetangx.com/exam/12345', 'https://other.xuetangx.com/result/12345']) {
    assert.equal(state.context.isSupportedPlatformPage(unsupported, 'yuketang'), false);
  }
});

test('Chaoxing uses the question heading instead of an option fontLabel', async () => {
  const state = loadParser(`<div class="questionLi"><h3 class="mark_name">1. 【单选题】析取范式的定义是？</h3>
    <ul><li><span class="fontLabel">A 一个合取子句</span></li><li><span class="fontLabel">B 只有一个析取子句</span></li></ul></div>`);
  const elements = state.parser.findQuestions();
  assert.equal(elements.length, 1);
  const question = state.parser.parseQuestion(elements[0], 0);
  assert.equal(question.title, '析取范式的定义是？');
  assert.match(await wordXml(question), /析取范式的定义是？/);
  const html = await htmlExport(question);
  assert.equal(parseHTML(html).document.querySelector('.stem').textContent, '析取范式的定义是？');
});

test('Chaoxing title selection skips option clearfix nodes and keeps all stem paragraphs', () => {
  const state = loadParser(`<div class="TiMu"><div class="stem"><p>已知关系 R。</p><p>下列结论成立的是？</p></div>
    <ul class="Zy_ulTop"><li class="clearfix">A 反对称性</li><li class="clearfix">B 反身性</li></ul></div>`);
  const question = state.parser.parseQuestion(state.document.querySelector('.TiMu'), 0);
  assert.equal(question.title, '已知关系 R。 下列结论成立的是？');
});

test('Chaoxing keeps a stem outside a nested questionInfo option container', () => {
  const state = loadParser(`<div class="TiMu"><h3 class="Zy_TItle">1. 【单选题】谓词公式包含哪些量词？</h3>
    <div class="questionInfo"><ul><li>A 全称量词和存在量词</li><li>B 没有量词</li></ul><button>标记</button></div></div>`);
  const elements = state.parser.findQuestions();
  assert.equal(elements.length, 1);
  const question = state.parser.parseQuestion(elements[0], 0);
  assert.equal(question.title, '谓词公式包含哪些量词？');
});

test('Chaoxing title fallback retains the stem when option classes are shared', () => {
  const state = loadParser(`<div class="questionLi"><div>一个公式的自由变元是指什么？</div>
    <ul><li><span class="fontLabel">A 未被量词约束的变元</span></li><li><span class="fontLabel">B 被量词约束的变元</span></li></ul></div>`);
  const question = state.parser.parseQuestion(state.document.querySelector('.questionLi'), 0);
  assert.equal(question.title, '一个公式的自由变元是指什么？');
});

test('Chaoxing does not export the first option as a missing stem', () => {
  const state = loadParser(`<div class="questionLi"><ul><li><span class="fontLabel">A 对</span></li><li><span class="fontLabel">B 错</span></li></ul></div>`);
  assert.throws(() => state.parser.parseQuestion(state.document.querySelector('.questionLi'), 0), /第1题.*题干/);
});

test('Chaoxing preserves multi-paragraph title containers and image-only stems', () => {
  for (const stem of [
    '<div class="Zy_TItle"><div class="clearfix">已知集合 A。</div><p>判断下列结论。</p></div>',
    '<h3 class="mark_name"><img src="/stem.png" alt="题干图"></h3>'
  ]) {
    const state = loadParser(`<div class="questionLi">${stem}<ul class="Zy_ulTop"><li>A 选项一</li><li>B 选项二</li></ul></div>`);
    const question = state.parser.parseQuestion(state.document.querySelector('.questionLi'), 0);
    if (stem.includes('<img')) {
      assert.equal(question.titleImages[0]?.src, 'https://mooc1.chaoxing.com/stem.png');
    } else {
      assert.equal(question.title, '已知集合 A。 判断下列结论。');
    }
  }
});

test('Chaoxing keeps separate questions inside a shared TiMu wrapper', () => {
  const state = loadParser(`<div class="TiMu"><div class="questionInfo"><h3 class="qtContent">1. 【单选题】第一道题干是什么？</h3>
    <ul><li>A 第一选项</li><li>B 第二选项</li></ul></div>
    <div class="questionInfo"><h3 class="qtContent">2. 【单选题】第二道题干是什么？</h3><ul><li>A 第一选项</li><li>B 第二选项</li></ul></div></div>`);
  const elements = state.parser.findQuestions();
  assert.equal(elements.length, 2);
  assert.deepEqual(Array.from(elements, (element, index) => state.parser.parseQuestion(element, index).title), ['第一道题干是什么？', '第二道题干是什么？']);
});

test('Chaoxing option images cannot substitute for an unreadable stem', () => {
  const state = loadParser(`<div class="questionLi"><h3 class="mark_name">1. 【单选题】</h3>
    <ul class="Zy_ulTop"><li><span class="fontLabel">A <img src="/one.png"></span></li><li><span class="fontLabel">B <img src="/two.png"></span></li></ul></div>`);
  assert.throws(() => state.parser.parseQuestion(state.document.querySelector('.questionLi'), 0), /第1题.*题干/);
});

test('Chaoxing content and all-frame extraction reject an incomplete paper with the question number', async () => {
  const state = loadParser(`<div class="questionLi"><h3 class="qtContent">1. 【单选题】第一道完整题干是什么？</h3><ul><li>A 选项一</li><li>B 选项二</li></ul></div>
    <div class="questionLi"><ul><li class="fontLabel">A 选项一</li><li class="fontLabel">B 选项二</li></ul></div>`);
  state.context.QuestionExportParser = state.window.QuestionExportParser;
  let handler;
  state.context.chrome.runtime.onMessage = { addListener: (listener) => { handler = listener; } };
  vm.runInContext(fs.readFileSync(path.join(root, 'content/content.js'), 'utf8'), state.context);
  const contentResult = await new Promise((resolve) => handler({ action: 'extractQuestions' }, {}, resolve));
  const [{ result: frameResult }] = await state.context.runExtractorInAllFrames(1);
  for (const result of [contentResult, frameResult]) {
    assert.equal(result.success, false);
    assert.equal(result.fatal, true);
    assert.match(result.error, /第2题.*题干/);
    assert.ok(!result.data);
  }
});

test('Chaoxing parser keeps answer, my-answer and analysis images in their own sections', () => {
  const state = loadParser(`<div class="questionLi"><h3 class="qtContent">简答题：说明图示<img src="/stem.png"></h3>
    <div class="mark_answer"><dl class="mark_fill colorDeep"><dt>我的答案：</dt><dd><img src="/mine.png"></dd></dl>
    <dl class="mark_fill colorGreen"><dt>正确答案：</dt><dd><img src="/correct.png"></dd></dl>
    <div class="analysis">答案解析：<img src="/analysis.png"></div></div></div>`);
  const question = state.parser.parseQuestion(state.document.querySelector('.questionLi'), 0);
  assert.deepEqual(Array.from(question.titleImages, (image) => image.src), ['https://mooc1.chaoxing.com/stem.png']);
  assert.deepEqual(Array.from(question.answerImages || [], (image) => image.src), ['https://mooc1.chaoxing.com/correct.png']);
  assert.deepEqual(Array.from(question.myAnswerImages || [], (image) => image.src), ['https://mooc1.chaoxing.com/mine.png']);
  assert.deepEqual(Array.from(question.analysisImages || [], (image) => image.src), ['https://mooc1.chaoxing.com/analysis.png']);
});

test('ordinary Yuketang DOM parser preserves stem and analysis images', () => {
  const state = loadParser('<div data-question-id="1"><div class="question-stem">图示说明<img src="/stem.png"></div><div class="analysis">解析<img src="/analysis.png"></div></div>', 'https://changjiang.yuketang.cn/exam/result');
  const question = state.parser.parseQuestion(state.document.querySelector('[data-question-id]'), 0);
  assert.equal(question.titleImages?.[0]?.src, 'https://changjiang.yuketang.cn/stem.png');
  assert.equal(question.analysisImages?.[0]?.src, 'https://changjiang.yuketang.cn/analysis.png');
});

test('parser preserves lazy-loaded images and small mathematical images', () => {
  const state = loadParser('<div class="questionLi"><img src="/loading.gif" data-src="/diagram.png"><img src="/formula.png" width="16" height="16"></div>');
  const images = state.parser.extractImagesFromNode(state.document.querySelector('.questionLi'));
  assert.deepEqual(Array.from(images, (image) => image.src), ['https://mooc1.chaoxing.com/diagram.png', 'https://mooc1.chaoxing.com/formula.png']);
});

test('empty Chaoxing analysis does not capture the AI explanation button', () => {
  for (const analysis of ['', '参考解析内容']) {
    const state = loadParser(`<div class="questionLi"><h3 class="qtContent">测试题干</h3><div class="mark_answer"><div class="analysis">答案解析：<span>${analysis}</span></div></div><a class="aiAssistant">AI讲解</a></div>`);
    const question = state.document.querySelector('.questionLi');
    assert.equal(state.parser.extractAnalysis(question), analysis || null);
  }
});

test('background download filename accepts a missing or empty title', () => {
  const source = fs.readFileSync(path.join(root, 'src/service-worker.js'), 'utf8').replace(/^import .*$/m, '');
  const context = vm.createContext({ chrome: { runtime: { onMessage: { addListener() {} } } }, console: quietConsole });
  vm.runInContext(source, context);
  assert.equal(context.sanitizeFilename(undefined), '题目');
  assert.equal(context.sanitizeFilename(''), '题目');
});

test('content extraction fails instead of exporting before font initialization finishes', async () => {
  const state = loadPopup();
  state.window.fontDecryptor.isReady = () => false;
  let handler;
  let parsed = false;
  state.context.chrome.runtime.onMessage = { addListener: (listener) => { handler = listener; } };
  state.context.setInterval = () => 1;
  state.context.clearInterval = () => {};
  state.context.QuestionExportParser = class {
    findQuestions() { parsed = true; return [{}]; }
    parseQuestion() { return { title: '未解密文本' }; }
    extractPageTitle() { return '字体测试'; }
  };
  vm.runInContext(fs.readFileSync(path.join(root, 'content/content.js'), 'utf8'), state.context);
  const result = await new Promise((resolve) => handler({ action: 'extractQuestions' }, {}, resolve));
  assert.equal(result.success, false);
  assert.equal(parsed, false);
  assert.match(result.error, /字体/);
});

test('AI workspace keeps image-only answers and my answers', async () => {
  const state = lmsState([{ content: { Body: '题干' }, user: { answer: '<img src="/correct.png">', my_answer: '<img src="/mine.png">' } }]);
  const result = await state.context.extractYuketangLmsGraphExercise(1, state.context.location.href);
  assert.equal(result.data.questions[0].answerImages?.[0]?.src, 'https://changjiang.yuketang.cn/correct.png');
  assert.equal(result.data.questions[0].myAnswerImages?.[0]?.src, 'https://changjiang.yuketang.cn/mine.png');
  assert.ok(!result.data.questions[0].answer.includes('<img'), 'HTML must not leak into Word text');
});

test('rich HTML export strips executable elements and unsafe URLs', async () => {
  const html = await htmlExport({ titleHtml: '<p onclick="alert(1)">题干</p><iframe src="https://example.invalid"></iframe><a href="javascript:alert(1)">参考</a><img src="javascript:alert(1)">', titleImages: [{ src: 'javascript:alert(2)' }] });
  const { document } = parseHTML(html);
  const stem = document.querySelector('.stem');
  assert.ok(!stem.querySelector('iframe, [onclick]'), 'unsafe element/handler preserved');
  assert.ok(!stem.innerHTML.includes('javascript:'), 'unsafe URL preserved');
});

test('all-frame font timeout is fatal and never parses undecoded questions', async () => {
  const state = loadPopup();
  state.window.fontDecryptor.isReady = () => false;
  state.context.setInterval = () => 1;
  state.context.clearInterval = () => {};
  let parsed = false;
  state.window.QuestionExportParser = class {
    findQuestions() { return [{}]; }
    parseQuestion() { parsed = true; return { title: '未解密文本' }; }
  };
  const results = await state.context.runExtractorInAllFrames(1);
  assert.equal(parsed, false);
  assert.equal(results[0].result.fatal, true);
  assert.match(results[0].result.error, /字体/);
});

test('all-frame selection preserves fatal errors even when another frame succeeds', async () => {
  const state = loadPopup();
  const failure = { success: false, fatal: true, error: '字体仍在加载，请稍后重试导出' };
  state.context.runExtractorInAllFrames = async () => [
    { result: { success: true, data: { totalCount: 1, questions: [{ title: '部分题目' }] } } },
    { result: failure }
  ];
  assert.equal(await state.context.extractQuestionsFromAllFrames(1), failure);
});

test('all-frame selection preserves a fatal error after content injection', async () => {
  const state = loadPopup();
  const failure = { success: false, fatal: true, error: '字体仍在加载，请稍后重试导出' };
  let runs = 0;
  state.context.runExtractorInAllFrames = async () => ++runs === 1 ? [] : [{ result: failure }];
  assert.equal(await state.context.extractQuestionsFromAllFrames(1), failure);
  assert.equal(runs, 2);
});

test('popup does not fallback to partial content after a fatal frame error', async () => {
  for (const platform of ['chaoxing', 'yuketang']) {
    const state = loadPopup();
    const failure = { success: false, fatal: true, error: '字体仍在加载，请稍后重试导出' };
    state.context.extractQuestionsFromAllFrames = async () => failure;
    state.context.extractYuketangAiExerciseFromAllFrames = async () => null;
    let fallback = false;
    state.context.requestQuestions = async () => { fallback = true; return { success: true }; };
    assert.equal(await state.context.extractQuestionsFromTab(1, platform), failure);
    assert.equal(fallback, false);
  }
});

test('a frame without questions cannot block export on font readiness', async () => {
  const state = loadPopup();
  state.window.fontDecryptor.isReady = () => false;
  state.context.setInterval = () => 1;
  state.context.clearInterval = () => {};
  state.window.QuestionExportParser = class {
    findQuestions() { return []; }
    getNoQuestionMessage() { return '没有题目'; }
  };
  const results = await state.context.runExtractorInAllFrames(1);
  assert.equal(results[0].result.error, '没有题目');
  assert.ok(!results[0].result.fatal);
});

test('AI DOM exports stem, options, my-answer, answer and analysis images to Word', async () => {
  const state = aiDomState();
  state.document.body.innerHTML = `<section class="question-main" data-question-id="1">
    <div class="question-title">图示对应哪一个选项？<img src="${png}" alt="AI题干图"></div>
    <div class="option-item">A. 图一<img src="${png}" alt="AI选项图"></div><div class="option-item">B. 图二</div>
    <div class="my-answer">我的答案：<img src="${png}" alt="AI作答图"></div>
    <div class="correct-answer">正确答案：<img src="${png}" alt="AI答案图"></div>
    <div class="analysis">答案解析：<img src="${png}" alt="AI解析图"></div></section>`;
  const [{ result }] = await state.context.runYuketangAiExerciseExtractorInAllFrames(1);
  assert.equal(result.success, true);
  const question = result.data.questions[0];
  assert.equal(question.titleImages?.[0]?.alt, 'AI题干图');
  assert.equal(question.options[0]?.images?.[0]?.alt, 'AI选项图');
  assert.equal(question.myAnswerImages?.[0]?.alt, 'AI作答图');
  assert.equal(question.answerImages?.[0]?.alt, 'AI答案图');
  assert.equal(question.analysisImages?.[0]?.alt, 'AI解析图');
  const xml = await wordXml(question);
  for (const alt of ['AI题干图', 'AI选项图', 'AI作答图', 'AI答案图', 'AI解析图']) assert.ok(xml.includes(alt), `missing ${alt}`);
});

test('AI DOM preserves image-only titles and labeled image-only options', async () => {
  const state = aiDomState();
  state.document.body.innerHTML = `<section class="question-main" data-question-id="1">
    <div class="question-title"><img data-src="/stem.png" src="/loading.gif"></div>
    <div class="option-item">A. <img data-src="/one.png" src="/loading.gif"></div>
    <div class="option-item">B. <img src="/two.png"></div></section>`;
  const [{ result }] = await state.context.runYuketangAiExerciseExtractorInAllFrames(1);
  assert.equal(result.success, true);
  const question = result.data.questions[0];
  assert.equal(question.titleImages?.[0]?.src, 'https://changjiang.yuketang.cn/stem.png');
  assert.equal(question.options.length, 2);
  assert.equal(question.options[0].label, 'A');
  assert.equal(question.options[0].images?.[0]?.src, 'https://changjiang.yuketang.cn/one.png');
  assert.match(question.titleHtml, /\/stem.png/);
  assert.doesNotMatch(question.titleHtml, /loading.gif/);
});

test('DOM question discovery preserves image sections through Word export', async () => {
  const state = loadParser(`<div class="questionLi"><h3 class="qtContent">简答题：请说明图示中的对应关系<img src="${png}" alt="发现题干图"></h3>
    <div class="mark_answer"><dl class="mark_fill colorDeep"><dt>我的答案：</dt><dd><img src="${png}" alt="发现作答图"></dd></dl>
    <dl class="mark_fill colorGreen"><dt>正确答案：</dt><dd><img src="${png}" alt="发现答案图"></dd></dl>
    <div class="analysis">答案解析：<img src="${png}" alt="发现解析图"></div></div></div>`);
  const elements = state.parser.findQuestions();
  assert.equal(elements.length, 1);
  const question = state.parser.parseQuestion(elements[0], 0);
  const xml = await wordXml(question);
  for (const alt of ['发现题干图', '发现作答图', '发现答案图', '发现解析图']) assert.ok(xml.includes(alt), `missing ${alt}`);
});

for (const stalledAt of ['headers', 'body']) {
  test(`Word image download timeout bounds stalled ${stalledAt} and preserves fallback URL`, async () => {
    let signal;
    let timeout;
    let cleared = false;
    const generator = loadGenerator({
      fetch: (_url, options) => {
        signal = options.signal;
        const stalled = () => new Promise((_resolve, reject) => {
          if (signal?.aborted) reject(new Error('Aborted'));
          else signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        });
        return stalledAt === 'headers' ? stalled() : Promise.resolve({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: stalled });
      },
      setTimeout: (callback, delay) => { timeout = { callback, delay }; return 7; },
      clearTimeout: (timer) => { if (timer === 7) cleared = true; }
    });
    const pending = generator.generate({ title: '图片超时', questions: [{ number: 1, title: '题干', titleImages: [{ src: 'https://example.invalid/stalled.png' }] }] });
    await Promise.resolve();
    assert.ok(signal, 'image fetch must receive an abort signal');
    assert.ok(timeout && timeout.delay > 0 && timeout.delay <= 15000, 'image fetch needs a bounded timeout');
    timeout.callback();
    const xml = unzipText(await docx.Packer.toBuffer(await pending), 'word/document.xml');
    assert.ok(signal.aborted);
    assert.ok(cleared, 'timeout must be cleared after abort');
    assert.match(xml, /图片加载失败/);
    assert.match(xml, /https:\/\/example.invalid\/stalled.png/);
  });
}

test('Word clears image timeout after a successful response', async () => {
  let cleared = false;
  const bytes = Uint8Array.from(Buffer.from(png.split(',')[1], 'base64')).buffer;
  const generator = loadGenerator({
    fetch: async () => ({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => bytes }),
    setTimeout: () => 8,
    clearTimeout: (timer) => { if (timer === 8) cleared = true; }
  });
  assert.equal(await generator.fetchImageData('https://example.invalid/ok.png'), bytes);
  assert.ok(cleared, 'successful download must clear its timeout');
});

test('AI DOM retains a standalone image-only question without options or answers', async () => {
  const state = aiDomState();
  state.document.body.innerHTML = `<section class="question-main" data-question-id="1"><div class="question-title"><img src="${png}" alt="独立图片题"></div></section>`;
  const [{ result }] = await state.context.runYuketangAiExerciseExtractorInAllFrames(1);
  assert.equal(result.success, true);
  assert.equal(result.data.totalCount, 1);
  const xml = await wordXml(result.data.questions[0]);
  assert.ok(xml.includes('独立图片题'));
});

test('HTML rich images inherit the export width constraint', async () => {
  const html = await htmlExport({ titleHtml: `<img src="${png}" width="2400" style="width:2400px">` });
  const { document } = parseHTML(html);
  const styles = document.querySelector('style').textContent;
  assert.match(styles, /\.rich img[^{}]*\{[^{}]*max-width:100%[^{}]*height:auto/);
  assert.ok(document.querySelector('.rich img'));
});

test('Chaoxing work/view keeps marked answers separate from accessibility text and grading icons', async () => {
  let number = 0;
  const block = (type, count, body) => `<div class="mark_item"><h2 class="type_tit">${type}（共${count}题）</h2>
    ${Array.from({ length: count }, () => `<div class="questionLi singleQuesId"><div class="aiArea"><div class="aiAreaContent">
      <h3 class="mark_name">${++number}. <span class="colorShallow">(${type})</span><span class="qtContent workTextWrap">第${number}题的题干</span></h3>
      ${body}</div><a class="aiAssistant">AI讲解</a></div></div>`).join('')}</div>`;
  const choice = (key) => `<ul class="mark_letter qtDetail"><li>A. 甲</li><li>B. 乙</li><li>C. 丙</li></ul>
    <div class="mark_answer"><div class="mark_key clearfix">
      <span class="colorDeep"><i>我的答案:</i><span class="stuAnswerContent">A</span></span>
      <span class="element-invisible-hidden colorDeep">:甲;</span>
      <span class="colorGreen"><i>正确答案:</i><span class="rightAnswerContent">${key}</span></span>
      <span class="element-invisible-hidden colorGreen">:${key === 'B' ? '乙;' : '乙; 丙;'}</span>
    </div><div class="analysis"><i>答案解析：</i></div></div>`;
  const written = (mine, standard) => `<div class="mark_answer">
    <dl class="mark_fill colorDeep"><dt>我的答案：</dt>${mine}</dl>
    <dl class="mark_fill colorGreen"><dt>正确答案：</dt>${standard}</dl></div>`;
  const state = loadParser('<h2 class="mark_title">练习一</h2>' +
    block('单选题', 15, choice('B').replace('B. 乙', 'B. chá')) + block('多选题', 4, choice('BC')) +
    block('填空题', 2, written(
      '<dd><span class="stuAnswerContent">(1)<p>甲</p></span><span class="marking_cuo">\ue901</span></dd><dd><span class="stuAnswerContent">(2)<p>乙</p></span><span class="marking_dui">\ue902</span></dd>',
      '<dd class="rightAnswerContent">(1) 丙</dd><dd class="rightAnswerContent">(2) 乙</dd>')) +
    block('简答题', 1, written('<dd class="stuAnswerContent"><p>作答内容</p></dd>', '<dd class="rightAnswerContent"><p>第一段</p><p>第二段</p></dd>')),
    'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view');
  const result = await state.context.extractQuestionsFromTab(1, 'chaoxing');
  assert.equal(result.success, true, result.error);
  const { questions, title, totalCount } = result.data;
  assert.equal(title, '练习一');
  assert.equal(totalCount, 22);
  questions.forEach((q, i) => {
    assert.equal(q.title, `第${i + 1}题的题干`);
    assert.equal(q.type, i < 15 ? '单选题' : i < 19 ? '多选题' : i < 21 ? '填空题' : '简答题');
  });
  assert.equal(questions[0].answer, 'B. chá');
  const html = parseHTML(await htmlExport(questions[0])).document;
  assert.deepEqual(Array.from(html.querySelectorAll('.opt.correct .lbl'), el => el.textContent), ['B']);
  assert.equal(questions[15].answer, 'B. 乙、C. 丙');
  assert.equal(questions[15].myAnswer, 'A. 甲');
  assert.equal(questions[15].analysis, null);
  assert.equal(questions[19].myAnswer, '(1) 甲 (2) 乙');
  assert.equal(questions[19].answer, '(1) 丙 (2) 乙');
  assert.equal(questions[21].myAnswer, '作答内容');
  assert.equal(questions[21].answer, '第一段 第二段');
  for (const render of [wordXml, htmlExport]) {
    assert.match(await render(questions[15]), /B\. 乙、C\. 丙/);
    assert.doesNotMatch(await render(questions[19]), /[\ue901\ue902]/);
  }
});

const icveUrl = 'https://zjy2.icve.com.cn/study/spocviewsJob?optionDisorder=1&titleDisorder=1';

function icvePage({ answer = 'B', analysis = '暂无解析', count = 1, stem = '请选择正确选项', type = '单选题' } = {}) {
  const control = type === '多选题' ? 'checkbox' : 'radio';
  const options = ['甲', '乙', '丙'].map((text, i) => `
    <div class="el-${control}-group text">
      <label class="el-${control} is-disabled${i === 0 ? ' is-checked' : ''}">
        <span class="el-${control}__input"><input disabled type="${control}" value="${'BCA'[i]}"></span>
        <span class="el-${control}__label"><div><span>${'ABC'[i]}.</span><span class="htmlP ql-editor">${text}</span></div></span>
      </label>
    </div>`).join('');
  return `<div class="viewExam"><div class="testNameBox"><span class="testName">第六次作业</span></div>
    <div class="subjectList"><div class="subjectDet"><div>
      <div class="titleBox"><div class="seeTitle titleTwo"><span class="xvhao">1.【${type} 】（10分）</span><br>
        <span class="htmlP ql-editor">${stem}</span></div><div><span>0.00</span> 分</div></div>
      <div class="optionList">${options}</div>
      <div class="answerDet"><div>正确答案：<span class="answer">${answer}</span>
        <div class="analysis">解析：<span>${analysis}</span></div></div></div>
    </div></div><div class="toTop"><a>返回</a></div></div>
    <div class="previewtab"><div class="taglist">${'<div class="tags"><a>1</a></div>'.repeat(count)}</div></div></div>`;
}

test('ICVE uses the displayed option order, keeps grading separate and exports both formats on demand', async () => {
  const state = loadPopup({ url: icveUrl });
  const { context, document, messages, blobs } = state;
  assert.ok(document.querySelector('button[data-platform="icve"]'));
  document.body.insertAdjacentHTML('beforeend', icvePage());
  let listener;
  context.chrome.runtime.onMessage = { addListener: fn => { listener = fn; } };
  context.chrome.tabs.sendMessage = async (_, message) => {
    if (!listener) throw new Error('Receiving end does not exist');
    return new Promise(resolve => listener(message, {}, resolve));
  };
  context.chrome.scripting.executeScript = async ({ target, files }) => {
    assert.equal(target.allFrames, false);
    for (const file of files.filter(f => f.startsWith('content/'))) {
      vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
    }
  };
  await context.handlePlatformExtract('icve');
  assert.equal(messages.length, 1, document.querySelector('#status').textContent);
  const data = messages[0].data;
  assert.equal(data.title, '第六次作业');
  assert.equal(data.platform, 'icve');
  assert.equal(data.totalCount, 1);
  const [q] = data.questions;
  assert.equal(q.number, 1);
  assert.equal(q.type, '单选题');
  assert.equal(q.title, '请选择正确选项');
  assert.deepEqual(Array.from(q.options, o => o.label + o.text), ['A甲', 'B乙', 'C丙']);
  assert.equal(q.myAnswer, 'A');
  assert.equal(q.correctAnswer, 'B');
  assert.equal(q.analysis, null);
  assert.equal(q.score, 0);
  const xml = await wordXml(q);
  assert.match(xml, /我的答案: .*?>A<.*?答案: .*?>B</s);
  assert.doesNotMatch(xml, /暂无解析|0\.00/);
  context.getSelectedExportFormat = () => 'html';
  await context.handlePlatformExtract('icve');
  const html = parseHTML(await blobs[0].text()).document;
  assert.equal(html.querySelector('.opt.correct .lbl').textContent, 'B');
  assert.equal(html.querySelector('.mine').textContent, '我的答案：A');
  assert.equal(html.querySelector('.ans').textContent, '正确答案：B');
  assert.equal(html.querySelector('.analysis'), null);
});

test('ICVE keeps images with their sections, handles multiple labels and omits hidden grading', () => {
  const state = loadParser(icvePage({
    type: '多选题', stem: '<img src="/stem.png">', answer: 'A，C', analysis: '示意图<img src="/analysis.png">'
  }).replace('>丙<', '><img src="/opt.png"><').replace('value="A"', 'value="A" checked'), icveUrl);
  const [row] = state.parser.findQuestions();
  const q = state.parser.parseQuestion(row, 0);
  assert.equal(q.myAnswer, 'A、C');
  assert.deepEqual([...q.correctLabels], ['A', 'C']);
  assert.equal(q.titleImages.length, 1);
  assert.match(q.titleImages[0].src, /stem\.png$/);
  assert.match(q.options[2].images[0].src, /opt\.png$/);
  assert.match(q.analysisImages[0].src, /analysis\.png$/);
  assert.match(q.analysis, /^示意图/);
  row.querySelector('.answerDet').setAttribute('hidden', '');
  const ungraded = state.parser.parseQuestion(row, 0);
  assert.equal(ungraded.correctAnswer, null);
  assert.equal(ungraded.myAnswer, 'A、C');
  assert.equal(ungraded.correctLabels.length + ungraded.analysisImages.length, 0);
  assert.equal(ungraded.analysis, null);
});

test('ICVE rejects unrelated pages, incomplete answer cards, missing stems and empty options', () => {
  const state = loadParser(icvePage({ count: 2 }), icveUrl);
  for (const url of ['https://zjy2.icve.com.cn/study/', 'https://zjy2.icve.com.cn.example.org/study/spocviewsJob', 'http://zjy2.icve.com.cn/study/spocviewsJob']) {
    assert.equal(state.context.isSupportedPlatformPage(url, 'icve'), false);
  }
  assert.throws(() => state.parser.findQuestions(), /答题卡共 2 题/);
  state.document.body.innerHTML = icvePage({ stem: '' });
  assert.throws(() => state.parser.parseQuestion(state.parser.findQuestions()[0], 0), /第1题未能读取题干/);
  state.document.body.innerHTML = icvePage().replace('>甲<', '><');
  assert.throws(() => state.parser.parseQuestion(state.parser.findQuestions()[0], 0), /第1题的选项内容不完整/);
  state.document.body.innerHTML = '<input type="radio">';
  assert.equal(state.parser.findQuestions().length, 0);
  assert.match(state.parser.getNoQuestionMessage(), /智慧职教/);
});
