const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { inflateRawSync } = require('node:zlib');
const { pathToFileURL } = require('node:url');
const { parseHTML } = require('linkedom');
const docx = require('docx');

const root = path.resolve(__dirname, '..');
const popupSource = fs.readFileSync(path.join(root, 'popup/popup.js'), 'utf8');
const parserSource = fs.readFileSync(path.join(root, 'content/parser.js'), 'utf8');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5mQAAAAASUVORK5CYII=';
const quietConsole = { log() {}, warn() {}, error() {} };

function loadPopup({ url = 'https://changjiang.yuketang.cn/v2/web/studentCards/12/34', format = 'docx', fetch, sendMessage } = {}) {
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
      runtime: {
        getURL: (name) => `chrome-extension://test/${name}`,
        sendMessage: async (message) => {
          messages.push(message);
          if (sendMessage) return await sendMessage(message);
          return { success: true };
        }
      },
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

function loadParser(html, url = 'https://mooc1.chaoxing.com/work/view') {
  const state = loadPopup({ url });
  state.document.body.innerHTML = html;
  vm.runInContext(parserSource, state.context);
  return { ...state, parser: new state.window.QuestionExportParser() };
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

test('Chaoxing preserves stem blanks, numbers unnumbered multi-blank answers, and finds pure image questions', () => {
  const state = loadParser(`
    <div class="mark_item">
      <h2 class="type_tit">一、填空题</h2>
      <div class="questionLi">
        <h3 class="mark_name">1. 队列的特点是<input type="text" value="">，栈的特点是<u></u>。</h3>
        <div class="mark_answer">
          <dl class="mark_fill colorDeep"><dt>我的答案：</dt><dd>FIFO</dd><dd>LIFO</dd></dl>
          <dl class="mark_fill colorGreen"><dt>正确答案：</dt><dd>先进先出</dd><dd>后进先出</dd></dl>
        </div>
      </div>
    </div>
    <div class="mark_item">
      <h2 class="type_tit">二、单选题</h2>
      <div class="questionLi">
        <h3 class="mark_name"><img src="/pure-stem.png"></h3>
        <ul class="mark_letter">
          <li>A. <img src="/opt-a.png"></li>
          <li>B. <img src="blob:https://mooc1.chaoxing.com/opt-b"></li>
        </ul>
      </div>
    </div>
  `);
  const els = state.parser.findQuestions();
  assert.equal(els.length, 2);

  const fillQ = state.parser.parseQuestion(els[0], 0);
  assert.equal(fillQ.type, '填空题');
  assert.match(fillQ.title, /队列的特点是\s*____\s*，栈的特点是\s*____\s*。/);
  assert.equal(fillQ.myAnswer, '(1) FIFO (2) LIFO');
  assert.equal(fillQ.correctAnswer, '(1) 先进先出 (2) 后进先出');

  const imgQ = state.parser.parseQuestion(els[1], 1);
  assert.equal(imgQ.titleImages[0].src, 'https://mooc1.chaoxing.com/pure-stem.png');
  assert.equal(imgQ.options.length, 2);
  assert.equal(imgQ.options[0].images[0].src, 'https://mooc1.chaoxing.com/opt-a.png');
  assert.equal(imgQ.options[1].images[0].src, 'blob:https://mooc1.chaoxing.com/opt-b');
});

test('Ketangpai supports fill-in-the-blank questions and images across stem, options, and analysis', () => {
  const state = loadParser(`
    <div class="student-detail-question-block plugins-testType-FillBlank">
      <div class="content-box">TCP 协议位于 <input type="text" value=""> 层，IP 协议位于 <span class="blank"></span> 层。<img src="/ktp-stem.png"></div>
      <div class="my-answer">我的答案：<input type="text" value="传输"><input type="text" value="网络"></div>
      <div class="answer-correct-type"><ul><li>传输层</li><li>网络层</li></ul></div>
      <div class="analysis">解析：示意图如下<img src="/ktp-ana.png"></div>
    </div>
    <div class="student-detail-question-block plugins-testType-SingleChoice">
      <div class="content-box"><img src="/ktp-pure.png"></div>
      <div class="SingleChoice-radio">
        <span class="el-radio__label">A. <img src="/ktp-a.png"></span>
        <span class="el-radio__label">B. <img src="/ktp-b.png"></span>
      </div>
      <div class="answer-correct-type">A</div>
    </div>
  `, 'https://www.ketangpai.com/student/homework/1');

  const els = state.parser.findQuestions();
  assert.equal(els.length, 2);

  const q1 = state.parser.parseQuestion(els[0], 0);
  assert.equal(q1.type, '填空题');
  assert.match(q1.title, /____/);
  assert.equal(q1.titleImages[0].src, 'https://www.ketangpai.com/ktp-stem.png');
  assert.equal(q1.correctAnswer, '(1) 传输层 (2) 网络层');
  assert.equal(q1.analysisImages[0].src, 'https://www.ketangpai.com/ktp-ana.png');

  const q2 = state.parser.parseQuestion(els[1], 1);
  assert.equal(q2.titleImages[0].src, 'https://www.ketangpai.com/ktp-pure.png');
  assert.equal(q2.options.length, 2);
  assert.equal(q2.options[0].images[0].src, 'https://www.ketangpai.com/ktp-a.png');
  assert.equal(q2.options[1].images[0].src, 'https://www.ketangpai.com/ktp-b.png');
});

test('Zhihuishu supports fill-in-the-blank questions and image options/stems', () => {
  const state = loadParser(`
    <div class="questionType" data-questionid="101">
      <div class="subject_describe"><p>1.【填空题】二叉树的遍历包括<input type="text" value="">和<input type="text" value="">。<img src="/zhs-stem.png"></p></div>
      <div class="my-answer">我的答案：先序 中序</div>
      <div class="rightAnswer">正确答案：(1) 先序 (2) 后序</div>
      <div class="analysis">解析：<img src="/zhs-ana.png"></div>
    </div>
    <div class="questionType" data-questionid="102">
      <div class="subject_describe"><p>2.【单选题】<img src="/zhs-img-q.png"></p></div>
      <ul class="examPaper_optionList">
        <li class="subject_node">A. <img src="/zhs-opt-a.png"></li>
        <li class="subject_node">B. <img src="/zhs-opt-b.png"></li>
      </ul>
    </div>
  `, 'https://onlineexamh5new.zhihuishu.com/stuExamWeb.html');

  const els = state.parser.findQuestions();
  assert.equal(els.length, 2);

  const q1 = state.parser.parseQuestion(els[0], 0);
  assert.equal(q1.type, '填空题');
  assert.match(q1.title, /____/);
  assert.equal(q1.titleImages[0].src, 'https://onlineexamh5new.zhihuishu.com/zhs-stem.png');
  assert.equal(q1.correctAnswer, '(1) 先序 (2) 后序');
  assert.equal(q1.analysisImages[0].src, 'https://onlineexamh5new.zhihuishu.com/zhs-ana.png');

  const q2 = state.parser.parseQuestion(els[1], 1);
  assert.equal(q2.titleImages[0].src, 'https://onlineexamh5new.zhihuishu.com/zhs-img-q.png');
  assert.equal(q2.options.length, 2);
  assert.equal(q2.options[0].images[0].src, 'https://onlineexamh5new.zhihuishu.com/zhs-opt-a.png');
});

test('ICVE supports fill-in-the-blank questions with student answer and images', () => {
  const icveUrl = 'https://zjy2.icve.com.cn/study/spocviewsJob?optionDisorder=1';
  const state = loadParser(`
    <div class="viewExam">
      <div class="testNameBox"><span class="testName">填空专项作业</span></div>
      <div class="subjectList">
        <div class="subjectDet">
          <div class="titleBox">
            <div class="seeTitle"><span class="xvhao">1.【填空题】（5分）</span><span class="htmlP">水的化学式是<input type="text" value="">。<img src="/icve-stem.png"></span></div>
            <div>5 分</div>
          </div>
          <div class="myAnswer"><span>H2O</span><img src="/icve-mine.png"></div>
          <div class="answerDet">
            <div>正确答案：<span class="answer"><ul><li>H2O</li><li>一氧化二氢</li></ul></span></div>
            <div class="analysis">解析：基础化学知识<img src="/icve-ana.png"></div>
          </div>
        </div>
      </div>
      <div class="previewtab"><div class="taglist"><div class="tags"><a>1</a></div></div></div>
    </div>
  `, icveUrl);

  const els = state.parser.findQuestions();
  assert.equal(els.length, 1);
  const q = state.parser.parseQuestion(els[0], 0);
  assert.equal(q.type, '填空题');
  assert.match(q.title, /____/);
  assert.match(q.myAnswer, /^H2O/);
  assert.equal(q.correctAnswer, '(1) H2O (2) 一氧化二氢');
  assert.equal(q.titleImages[0].src, 'https://zjy2.icve.com.cn/icve-stem.png');
  assert.equal(q.myAnswerImages[0].src, 'https://zjy2.icve.com.cn/icve-mine.png');
  assert.equal(q.analysisImages[0].src, 'https://zjy2.icve.com.cn/icve-ana.png');
});

test('Yuketang AI workspace API and studentCards format structured fill-in-the-blank answers and images', async () => {
  const lms = loadPopup({
    url: 'https://changjiang.yuketang.cn/v2/web/ai-workspace/lms-graph/12/exercise/34',
    fetch: async (url) => ({
      ok: true,
      json: async () => url.includes('leaf_info')
        ? { data: { name: '填空测试', leaf_type_id: 34 } }
        : {
            data: {
              problems: [{
                content: { TypeText: '填空题', Body: '第一空[填空1]，第二空[填空2]' },
                user: {
                  answer: { 1: ['队列', 'Queue'], 2: ['栈'] },
                  my_answer: { content: '我的作答', pics: [{ pic: '/my-fill.png' }] }
                }
              }]
            }
          }
    })
  });
  const lmsRes = await lms.context.extractYuketangLmsGraphExercise(1, lms.context.location.href);
  assert.equal(lmsRes.success, true);
  const q = lmsRes.data.questions[0];
  assert.doesNotMatch(q.answer, /\[object Object\]/);
  assert.equal(q.answer, '(1) 队列、Queue (2) 栈');
  assert.equal(q.myAnswer, '我的作答');
  assert.equal(q.myAnswerImages[0].src, 'https://changjiang.yuketang.cn/my-fill.png');

  const cards = loadPopup({
    url: 'https://changjiang.yuketang.cn/v2/web/studentCards/12/34',
    fetch: async () => ({
      ok: true,
      json: async () => ({
        data: {
          Title: '图片填空习题集',
          Slides: [{
            Problem: { ProblemID: 1, ProblemType: 2 },
            Cover: '/slide-cover.png',
            ProblemBodys: {},
            problem_result: { problem_type: 2, answer: ['答案一', '答案二'] }
          }]
        }
      })
    })
  });
  const cardRes = await cards.context.extractYuketangCards(1, cards.context.location.href);
  assert.equal(cardRes.success, true);
  assert.equal(cardRes.data.questions[0].type, '填空题');
  assert.equal(cardRes.data.questions[0].answer, '(1) 答案一 (2) 答案二');
  assert.equal(cardRes.data.questions[0].titleImages[0].src, 'https://changjiang.yuketang.cn/slide-cover.png');
});

test('Vision OCR module deduplicates images, parses LLM output, supports keep_both and text_only, and preserves failures', async () => {
  const vision = await import(pathToFileURL(path.join(root, 'src/vision-ocr.js')).href);

  assert.equal(vision.normalizeChatCompletionsUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(vision.normalizeChatCompletionsUrl('http://localhost:11434/v1/chat/completions'), 'http://localhost:11434/v1/chat/completions');
  assert.throws(() => vision.normalizeChatCompletionsUrl('ftp://invalid.example'), /http/);

  let apiCalls = 0;
  const mockFetch = async (url, init) => {
    apiCalls += 1;
    const body = JSON.parse(init.body);
    const imgUrl = body.messages[1].content[1].image_url.url;
    if (imgUrl.includes('FAIL')) {
      return { ok: false, status: 500, json: async () => ({ error: { message: 'mock failure' } }) };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: '<think>reasoning</think>若 $x^2 = 4$，则 $x = ____$'
          }
        }]
      })
    };
  };

  const progressEvents = [];
  const data = {
    title: '视觉识别试卷',
    questions: [
      {
        number: 1,
        type: '填空题',
        title: '图片题目',
        titleImages: [{ src: png, dataUrl: png, alt: '图1' }],
        options: [],
        answer: '[图片]',
        answerImages: [{ src: png, dataUrl: png, alt: '同图去重' }]
      },
      {
        number: 2,
        type: '单选题',
        title: '第二题',
        titleImages: [{ src: 'data:image/png;base64,FAIL', dataUrl: 'data:image/png;base64,FAIL', alt: '失败图' }],
        options: [{ label: 'A', text: '图片选项', images: [{ src: png, dataUrl: png }] }]
      }
    ]
  };

  const textOnlyRes = await vision.processQuestionsWithVisionOcr(
    data,
    { enabled: true, apiBaseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini', mode: 'text_only' },
    { fetch: mockFetch, onProgress: (p) => progressEvents.push(p) }
  );

  // Two unique images (png + FAIL) => only 2 API calls despite 4 image references
  assert.equal(apiCalls, 2);
  assert.equal(textOnlyRes.stats.unique, 2);
  assert.equal(textOnlyRes.stats.succeeded, 1);
  assert.equal(textOnlyRes.stats.failed, 1);
  assert.deepEqual(Object.keys(textOnlyRes.stats).sort(), ['failed', 'succeeded', 'total', 'unique']);
  assert.ok(Object.values(textOnlyRes.stats).every(Number.isInteger));
  assert.ok(progressEvents.length >= 2);

  const q1 = textOnlyRes.data.questions[0];
  assert.equal(q1.title, '若 $x^2 = 4$，则 $x = ____$');
  assert.equal(q1.answer, '若 $x^2 = 4$，则 $x = ____$');
  // text_only removes succeeded images
  assert.equal(q1.titleImages.length, 0);

  const q2 = textOnlyRes.data.questions[1];
  // failed image is retained even in text_only mode so nothing is lost
  assert.equal(q2.titleImages.length, 1);
  assert.equal(q2.options[0].text, '若 $x^2 = 4$，则 $x = ____$');
  assert.equal(q2.options[0].images.length, 0);

  const keepBothRes = await vision.processQuestionsWithVisionOcr(
    data,
    { enabled: true, apiBaseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini', mode: 'keep_both' },
    { fetch: mockFetch }
  );
  assert.equal(keepBothRes.data.questions[0].titleImages.length, 1);
  assert.equal(keepBothRes.data.questions[0].title, '若 $x^2 = 4$，则 $x = ____$');
});

test('Word multiline runs, HTML offline dataUrl, and Markdown export work with OCR text', async () => {
  const generator = loadGenerator();
  const doc = await generator.generate({
    title: 'OCR导出测试',
    questions: [{
      number: 1,
      type: '填空题',
      title: '第一行题干\n第二行公式 $E=mc^2$',
      titleImages: [{ src: 'https://example.invalid/blocked.png', dataUrl: png, alt: '内联图' }],
      myAnswer: '(1) 质量 (2) 光速',
      correctAnswer: '(1) 质量 (2) 光速'
    }]
  });
  const xml = unzipText(await docx.Packer.toBuffer(doc), 'word/document.xml');
  assert.ok(xml.includes('第一行题干'));
  assert.ok(xml.includes('第二行公式 $E=mc^2$'));
  assert.ok(xml.includes('<w:br/>'));
  assert.ok(xml.includes('内联图'));

  const state = loadPopup({ format: 'md' });
  const md = state.context.buildQuizMarkdown({
    title: 'Markdown测试',
    questions: [{
      number: 1,
      type: '填空题',
      title: '题干 ____',
      myAnswer: '(1) 答案A',
      correctAnswer: '(1) 答案B',
      analysis: '解析正文'
    }]
  });
  assert.match(md, /# Markdown测试/);
  assert.match(md, /## 1\. \[填空题\]/);
  assert.match(md, /\*\*正确答案：\*\* \(1\) 答案B/);

  await state.context.downloadQuizHTML({
    title: '离线HTML测试',
    questions: [{
      number: 1,
      type: '单选题',
      title: '带离线图题干',
      titleImages: [{ src: 'https://example.invalid/remote.png', dataUrl: png, alt: '离线图' }],
      options: []
    }]
  });
  const html = await state.blobs[0].text();
  assert.ok(html.includes(png), 'HTML export should prefer inlined dataUrl for offline viewing');
});

test('bundled background/service-worker.js runs in a pure WebWorker sandbox for OCR + Word download', async () => {
  const swBundle = fs.readFileSync(path.join(root, 'background/service-worker.js'), 'utf8');
  let listener;
  const downloads = [];
  const jobUpdates = [];
  const swSandbox = {
    console: quietConsole,
    setTimeout, clearTimeout,
    URL, Blob, Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder,
    atob, btoa, AbortController,
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.messages?.[0]?.content?.[0]?.text?.includes('Reply OK')) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: 'OK' } }] }) };
      }
      return { ok: true, json: async () => ({ choices: [{ message: { content: '图像识别题干：求 $\\int_0^1 x\\,dx$' } }] }) };
    },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => { jobUpdates.push(msg); }
      },
      downloads: {
        download: async (opts) => { downloads.push(opts); return 1; }
      }
    }
  };
  swSandbox.self = swSandbox;
  swSandbox.globalThis = swSandbox;

  vm.runInContext(swBundle, vm.createContext(swSandbox), { filename: 'background/service-worker.js' });
  assert.equal(typeof listener, 'function');

  const dispatch = (msg) => new Promise((resolve) => listener(msg, {}, resolve));

  const connRes = await dispatch({
    action: 'testVisionOcr',
    ocrConfig: { apiBaseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' }
  });
  assert.equal(connRes.success, true);
  assert.equal(connRes.reply, 'OK');

  const genRes = await dispatch({
    action: 'generateDocx',
    ocrConfig: { enabled: true, apiBaseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini', mode: 'keep_both' },
    data: {
      title: '纯图试卷',
      questions: [{
        number: 1,
        type: '填空题',
        title: '图片题目',
        titleImages: [{ src: png, dataUrl: png, alt: '公式图' }],
        options: [],
        correctAnswer: '1/2'
      }]
    }
  });
  assert.equal(genRes.success, true, genRes.error);
  assert.equal(genRes.ocrStats.succeeded, 1);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0].filename, /^纯图试卷_\d+\.docx$/);
  assert.ok(downloads[0].url.startsWith('data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,'));

  const docxBuf = Buffer.from(downloads[0].url.split(',')[1], 'base64');
  const xml = unzipText(docxBuf, 'word/document.xml');
  assert.ok(xml.includes('图像识别题干：求 $\\int_0^1 x\\,dx$'));
  assert.ok(xml.includes('公式图'));
  assert.ok(jobUpdates.some((u) => u.action === 'exportJobUpdate' && u.job?.stage === 'ocr'));

  const statusRes = await dispatch({ action: 'getExportJobStatus' });
  assert.equal(statusRes.success, true);
  assert.equal(statusRes.job.state, 'done');
});

test('popup UI tabs, active platform detection, API key toggle, and usage guide work properly', async () => {
  const state = loadPopup({ url: 'https://mooc1.chaoxing.com/work/view' });
  await new Promise((resolve) => setImmediate(resolve));

  const { document } = state;
  assert.ok(document.querySelector('#tab-export').classList.contains('active'));
  assert.ok(!document.querySelector('#tab-guide').classList.contains('active'));
  assert.match(document.querySelector('#page-detect-pill').textContent, /学习通/);
  assert.ok(document.querySelector('[data-platform-card="chaoxing"]').classList.contains('is-current'));

  document.querySelector('#ocr-toggle-btn').click();
  assert.ok(document.querySelector('#tab-ocr').classList.contains('active'));
  assert.ok(!document.querySelector('#tab-export').classList.contains('active'));

  const keyInput = document.querySelector('#ocr-api-key');
  const eyeBtn = document.querySelector('#ocr-key-toggle');
  assert.equal(keyInput.type, 'password');
  eyeBtn.click();
  assert.equal(keyInput.type, 'text');
  eyeBtn.click();
  assert.equal(keyInput.type, 'password');

  document.querySelector('.tab-btn[data-tab="guide"]').click();
  assert.ok(document.querySelector('#tab-guide').classList.contains('active'));
  assert.ok(document.querySelectorAll('#tab-guide .step-list li').length >= 3);
  assert.ok(document.querySelectorAll('#tab-guide .faq-item').length >= 3);
});

test('Vision OCR fetches models from OpenAI /models and Ollama /api/tags and prioritizes vision models', async () => {
  const vision = await import(pathToFileURL(path.join(root, 'src/vision-ocr.js')).href);

  assert.equal(vision.normalizeModelsUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/models');
  assert.equal(vision.normalizeModelsUrl('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1/models');

  const openaiRes = await vision.fetchAvailableModels(
    { apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'key-123' },
    async (url, opts) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/openai/models');
      assert.equal(opts.headers.Authorization, 'Bearer key-123');
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'text-embedding-004' },
            { id: 'models/gemini-2.5-pro' },
            { id: 'deepseek-r1' },
            { id: 'models/gemini-2.5-flash' }
          ]
        })
      };
    }
  );
  assert.equal(openaiRes.total, 4);
  assert.equal(openaiRes.visionCount, 2);
  assert.equal(openaiRes.models[0].id, 'gemini-2.5-flash');
  assert.equal(openaiRes.models[1].id, 'gemini-2.5-pro');
  assert.equal(openaiRes.models[0].isVisionLikely, true);
  assert.equal(openaiRes.models[3].id, 'text-embedding-004');

  const ollamaCalls = [];
  const ollamaRes = await vision.fetchAvailableModels(
    { apiBaseUrl: 'http://localhost:11434/v1', apiKey: '' },
    async (url) => {
      ollamaCalls.push(url);
      if (url.endsWith('/v1/models')) {
        return { ok: false, status: 404, json: async () => ({ error: { message: 'not found' } }) };
      }
      return {
        ok: true,
        json: async () => ({
          models: [{ name: 'qwen2.5vl:7b' }, { name: 'llama3.1:8b' }]
        })
      };
    }
  );
  assert.deepEqual(ollamaCalls, ['http://localhost:11434/v1/models', 'http://localhost:11434/api/tags']);
  assert.equal(ollamaRes.models[0].id, 'qwen2.5vl:7b');
  assert.equal(ollamaRes.models[0].isVisionLikely, true);
});

test('popup fetches available models into grouped picker, filters vision models, and fills model input', async () => {
  const state = loadPopup({
    url: 'https://mooc1.chaoxing.com/work/view',
    sendMessage: async (msg) => {
      if (msg.action === 'fetchVisionModels') {
        return {
          success: true,
          total: 3,
          visionCount: 2,
          models: [
            { id: 'gpt-4.1-mini', isVisionLikely: true },
            { id: 'qwen3-vl-plus', isVisionLikely: true },
            { id: 'deepseek-chat', isVisionLikely: false }
          ]
        };
      }
      return { success: true };
    }
  });
  const { document } = state;
  document.querySelector('#ocr-base-url').value = 'https://api.example.com/v1';
  document.querySelector('#ocr-model').value = '';
  document.querySelector('#ocr-fetch-models-btn').click();
  await new Promise((resolve) => setImmediate(resolve));

  const picker = document.querySelector('#ocr-model-picker');
  const select = document.querySelector('#ocr-model-select');
  assert.ok(!picker.classList.contains('hidden'));
  assert.equal(select.querySelectorAll('optgroup').length, 2);
  assert.equal(document.querySelector('#ocr-model').value, 'gpt-4.1-mini');

  select.querySelectorAll('option').forEach((opt) => {
    opt.selected = opt.value === 'qwen3-vl-plus';
  });
  select.dispatchEvent(new state.window.Event('change'));
  assert.equal(document.querySelector('#ocr-model').value, 'qwen3-vl-plus');

  const visionOnly = document.querySelector('#ocr-vision-only');
  visionOnly.checked = true;
  visionOnly.dispatchEvent(new state.window.Event('change'));
  assert.equal(select.querySelectorAll('option[value="deepseek-chat"]').length, 0);
  assert.equal(select.querySelectorAll('option[value="qwen3-vl-plus"]').length, 1);
});

test('Ollama guide auto-shows for Ollama preset/local URL and switches macOS/Windows commands', () => {
  const state = loadPopup({ url: 'https://mooc1.chaoxing.com/work/view' });
  const { document } = state;
  const guide = document.querySelector('#ollama-guide');
  const preset = document.querySelector('#ocr-preset');

  assert.ok(guide.classList.contains('hidden'));

  const pickOption = (sel, val) => {
    sel.querySelectorAll('option').forEach((opt) => {
      if (opt.value === val) opt.setAttribute('selected', '');
      else opt.removeAttribute('selected');
    });
    sel.dispatchEvent(new state.window.Event('change'));
  };

  pickOption(preset, 'ollama');
  assert.ok(!guide.classList.contains('hidden'));

  const winBtn = guide.querySelector('.os-btn[data-os="win"]');
  winBtn.click();
  assert.ok(winBtn.classList.contains('active'));
  assert.ok(!guide.querySelector('[data-os-only="win"]').classList.contains('hidden'));
  assert.ok(guide.querySelector('[data-os-only="mac"]').classList.contains('hidden'));

  pickOption(preset, 'openai');
  assert.ok(guide.classList.contains('hidden'));
});

test('Vision OCR surfaces actionable OLLAMA_ORIGINS hint on local 403', async () => {
  const vision = await import(pathToFileURL(path.join(root, 'src/vision-ocr.js')).href);
  await assert.rejects(
    () => vision.fetchAvailableModels(
      { apiBaseUrl: 'http://localhost:11434/v1', apiKey: '' },
      async () => ({ ok: false, status: 403, text: async () => 'Forbidden' })
    ),
    /OLLAMA_ORIGINS/
  );
  await assert.rejects(
    () => vision.testVisionOcrConnection(
      { apiBaseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'qwen2.5vl' },
      async () => ({ ok: false, status: 403, text: async () => 'Forbidden' })
    ),
    /OLLAMA_ORIGINS/
  );
});

test('Word and HTML exports apply FangSong_GB2312 for Chinese and Times New Roman for English by default', async () => {
  const generator = loadGenerator();
  const doc = await generator.generate({
    title: '字体测试 Exam 2026',
    questions: [{
      number: 1,
      type: '单选题',
      title: '测试题干 CPU 与 RAM',
      options: [{ label: 'A', text: '选项 Alpha' }],
      answer: 'A. 选项 Alpha'
    }]
  });
  const buf = await docx.Packer.toBuffer(doc);
  const stylesXml = unzipText(buf, 'word/styles.xml');
  const docXml = unzipText(buf, 'word/document.xml');
  assert.match(stylesXml, /w:ascii="Times New Roman"/);
  assert.match(stylesXml, /w:eastAsia="方正仿宋_GB2312"/);
  assert.match(docXml, /w:ascii="Times New Roman"/);
  assert.match(docXml, /w:eastAsia="方正仿宋_GB2312"/);

  const state = loadPopup({ format: 'html' });
  await state.context.downloadQuizHTML({
    title: 'HTML字体测试',
    questions: [{ number: 1, type: '单选题', title: '中文 English 123', options: [] }]
  });
  const html = await state.blobs[0].text();
  assert.match(html, /font-family:"Times New Roman","方正仿宋_GB2312"/);
});

test('popout button launches standalone window with current tabId and closes popup', async () => {
  const createdWindows = [];
  let closed = false;
  const state = loadPopup({ url: 'https://mooc1.chaoxing.com/work/view' });
  state.context.chrome.tabs.query = async () => [{ id: 42, url: 'https://mooc1.chaoxing.com/work/view' }];
  state.context.chrome.windows = {
    create: async (opts) => { createdWindows.push(opts); return { id: 99 }; }
  };
  state.window.close = () => { closed = true; };

  state.document.querySelector('#popout-btn').click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(createdWindows.length, 1);
  assert.equal(createdWindows[0].type, 'popup');
  assert.match(createdWindows[0].url, /popup\/popup\.html\?standalone=1&tabId=42$/);
  assert.equal(closed, true);
});

test('standalone window resolves active tab from normal browser window and enables responsive class', async () => {
  const { window } = parseHTML(fs.readFileSync(path.join(root, 'popup/popup.html'), 'utf8'));
  const extUrl = new URL('chrome-extension://test/popup/popup.html?standalone=1&tabId=7');
  const sandbox = {
    window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node,
    location: extUrl, URL, URLSearchParams, Blob, AbortController,
    console: quietConsole, setTimeout: (cb) => { queueMicrotask(cb); return 1; },
    clearTimeout() {}, setInterval, clearInterval,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    performance: { getEntriesByType: () => [] },
    chrome: {
      tabs: { query: async () => [{ id: 88, url: 'https://changjiang.yuketang.cn/v2/web/studentCards/1/2' }] },
      windows: {
        getLastFocused: async () => ({
          tabs: [{ id: 88, active: true, url: 'https://changjiang.yuketang.cn/v2/web/studentCards/1/2' }]
        })
      },
      runtime: { getURL: (name) => `chrome-extension://test/${name}`, sendMessage: async () => ({ success: true }) },
      scripting: { executeScript: async () => [] }
    }
  };
  window.location = extUrl;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(popupSource, ctx, { filename: 'popup.js' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(window.document.body.classList.contains('is-standalone'));
  assert.ok(window.document.querySelector('#popout-btn').classList.contains('hidden'));
  assert.ok(!window.document.querySelector('#standalone-pill').classList.contains('hidden'));
  assert.match(window.document.querySelector('#page-detect-pill').textContent, /雨课堂/);
  const target = await ctx.resolveTargetTab();
  assert.equal(target.id, 88);
});

test('popup restores running progress bar and completed export history from chrome.storage.local', async () => {
  const storedRunning = {
    exportJobState: {
      state: 'running',
      platform: '学习通',
      stage: 'ocr',
      percent: 58,
      message: '正在识别图片文字 4/7...',
      updatedAt: Date.now()
    }
  };
  const makeState = (storeData) => {
    const { window } = parseHTML(fs.readFileSync(path.join(root, 'popup/popup.html'), 'utf8'));
    const loc = new URL('https://mooc1.chaoxing.com/work/view');
    const store = { ...storeData };
    const sandbox = {
      window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node,
      location: loc, URL, URLSearchParams, Blob, AbortController,
      console: quietConsole, setTimeout: (cb) => { queueMicrotask(cb); return 1; },
      clearTimeout() {}, setInterval, clearInterval,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      performance: { getEntriesByType: () => [] },
      chrome: {
        tabs: { query: async () => [{ id: 1, url: loc.href }] },
        storage: {
          local: {
            get: async () => ({ ...store }),
            set: async (patch) => { Object.assign(store, patch); }
          }
        },
        runtime: { getURL: (name) => `chrome-extension://test/${name}`, sendMessage: async () => ({ success: true }) },
        scripting: { executeScript: async () => [] }
      }
    };
    window.location = loc;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(popupSource, ctx, { filename: 'popup.js' });
    return { window, document: window.document, store };
  };

  const running = makeState(storedRunning);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!running.document.querySelector('#progress-wrap').classList.contains('hidden'));
  assert.equal(running.document.querySelector('#progress-percent').textContent, '58%');
  assert.match(running.document.querySelector('#status').textContent, /4\/7/);
  assert.equal(running.document.querySelector('.platform-btn').disabled, true);

  const completed = makeState({
    exportJobState: {
      state: 'done',
      platform: '雨课堂',
      format: 'docx',
      totalQuestions: 18,
      stats: { unique: 4, succeeded: 4, failed: 0 },
      message: '雨课堂成功导出 18 道题目',
      updatedAt: Date.now()
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(completed.document.querySelector('#progress-wrap').classList.contains('hidden'));
  assert.ok(!completed.document.querySelector('#result').classList.contains('hidden'));
  assert.match(completed.document.querySelector('#result').textContent, /上次导出记录/);
  assert.match(completed.document.querySelector('#result').textContent, /18/);
  assert.match(completed.document.querySelector('#result').textContent, /4\/4/);

  completed.document.querySelector('#clear-job-btn').click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(completed.document.querySelector('#result').classList.contains('hidden'));
  assert.equal(completed.store.exportJobState.state, 'idle');
});

test('IPMPH parser extracts A1, A3 shared stem, B1 shared options, X multi-choice, fill-in, images, and paper title', async () => {
  const ipmphUrl = 'https://tk.ipmph.com/exam/a/exam/examTask/viewPaper?id=abc&paper.id=def';
  const state = loadParser(`
    <table class="table table-bordered">
      <thead><tr><th>姓名</th><th>作业名称</th></tr></thead>
      <tbody><tr><td>测试学生</td><td>常见症状</td></tr></tbody>
    </table>
    <div class="list_papers mt15 question_img">
      <div class="list_papers_head"><span class="ju_pl5">题型：A1</span></div>
      <div class="test_paper">
        <span class="test_paper_head">1.<rich-text class="font_rate">下面哪种疾病与链球菌感染有关</rich-text>&nbsp;(0.5分)</span>
        <ul>
          <li><span class="xh ">A</span><rich-text class="font_rate">类风湿关节炎</rich-text></li>
          <li class="color_green"><span class="xh color_green">B</span><rich-text class="font_rate">风湿热</rich-text></li>
        </ul>
        <p class="text_bt"><span class="answer">正确答案: </span><span class="answer_d"><rich-text>B</rich-text></span><span class="answer">学生答案：</span><span class="answer_d"><rich-text>A</rich-text></span></p>
        <div><span>试题解析：</span><span class="jie">链球菌感染后引起风湿热。</span></div>
      </div>
    </div>
    <div class="list_papers mt15 question_img">
      <div class="list_papers_head"><span class="ju_pl5">题型：A3</span></div>
      <span class="test_paper_head">（2-3共用题干）&nbsp;<rich-text class="font_rate">患者，男，45岁，胸痛。<img src="/case.png"></rich-text></span>
      <div class="test_paper">
        <div class="test_paper"><span class="test_paper_head">2.<rich-text class="font_rate">最可能诊断是</rich-text>&nbsp;(0.3分)</span></div>
        <div class="test_paper"><ul><li><span class="xh ">A</span><rich-text>心绞痛</rich-text></li><li><span class="xh ">B</span><rich-text>急性心肌梗死</rich-text></li></ul></div>
        <p class="text_bt"><span class="answer">正确答案: </span><span class="answer_d"><rich-text>B</rich-text></span><span class="answer">学生答案：</span><span class="answer_d"><rich-text>B</rich-text></span></p>
        <div><span>试题解析：</span><span class="jie">暂无解析</span></div>
        <div class="test_paper"><span class="test_paper_head">3.<rich-text class="font_rate">首选检查是</rich-text>&nbsp;(0.3分)</span></div>
        <div class="test_paper"><ul><li><span class="xh ">A</span><rich-text>心电图</rich-text></li><li><span class="xh ">B</span><rich-text>超声</rich-text></li></ul></div>
        <p class="text_bt"><span class="answer">正确答案: </span><span class="answer_d"><rich-text>A</rich-text></span><span class="answer">学生答案：</span><span class="answer_d"><rich-text>A</rich-text></span></p>
        <div><span>试题解析：</span><span class="jie">暂无解析</span></div>
      </div>
    </div>
    <div class="list_papers mt15 question_img">
      <div class="list_papers_head"><span class="ju_pl5">题型：B1</span></div>
      <div class="test_paper">
        <span class="test_paper_head">（4-5）&nbsp;<rich-text>共用备选答案</rich-text></span>
        <ul>
          <li>A.&nbsp;&nbsp;<rich-text class="font_rate">呕血伴上腹痛</rich-text></li>
          <li>B.&nbsp;&nbsp;<rich-text class="font_rate">呕血伴脾脏肿大</rich-text></li>
        </ul>
        <div class="test_paper">
          <span class="test_paper_head">4.<rich-text class="font_rate">肝硬化门脉高压</rich-text>&nbsp;(0.4分)</span>
          <p class="text_bt"><span class="answer">正确答案: </span><span class="answer_d"><rich-text>B</rich-text></span><span class="answer">学生答案：</span><span class="answer_d"><rich-text>B</rich-text></span></p>
        </div>
        <div><span>试题解析：</span><span class="jie">暂无解析</span></div>
        <div class="test_paper">
          <span class="test_paper_head">5.<rich-text class="font_rate">消化性溃疡</rich-text>&nbsp;(0.4分)</span>
          <p class="text_bt"><span class="answer">正确答案: </span><span class="answer_d"><rich-text>A</rich-text></span><span class="answer">学生答案：</span><span class="answer_d"><rich-text>A</rich-text></span></p>
        </div>
        <div><span>试题解析：</span><span class="jie">消化性溃疡常伴节律性上腹痛。</span></div>
      </div>
    </div>
    <div class="list_papers mt15 question_img">
      <div class="list_papers_head"><span class="ju_pl5">题型：填空题</span></div>
      <div class="test_paper">
        <span class="test_paper_head">6.<rich-text class="font_rate">正常成人安静心率为<input type="text" value="">次/分。</rich-text>&nbsp;(1分)</span>
        <p class="text_bt"><span class="answer">正确答案: </span><span class="answer_d"><rich-text>60-100</rich-text></span><span class="answer">学生答案：</span><span class="answer_d"><rich-text>60-100</rich-text></span></p>
        <div><span>试题解析：</span><span class="jie">暂无解析</span></div>
      </div>
    </div>
  `, ipmphUrl);

  assert.equal(state.parser.platform, 'ipmph');
  assert.equal(state.parser.extractPageTitle(), '常见症状');
  const els = state.parser.findQuestions();
  assert.equal(els.length, 6);
  const qs = els.map((el, i) => state.parser.parseQuestion(el, i));

  assert.equal(qs[0].type, 'A1型题');
  assert.equal(qs[0].options[1].text, '风湿热');
  assert.equal(qs[0].correctAnswer, 'B. 风湿热');
  assert.equal(qs[0].myAnswer, 'A. 类风湿关节炎');
  assert.equal(qs[0].analysis, '链球菌感染后引起风湿热。');

  assert.equal(qs[1].type, 'A3型题');
  assert.match(qs[1].title, /2-3共用题干.*患者，男，45岁[\s\S]*最可能诊断是/);
  assert.equal(qs[1].titleImages[0].src, 'https://tk.ipmph.com/case.png');
  assert.equal(qs[1].analysis, null);
  assert.match(qs[2].title, /同2-3共用题干[\s\S]*首选检查是/);
  assert.equal(qs[2].correctAnswer, 'A. 心电图');

  assert.equal(qs[3].type, 'B1型题');
  assert.equal(qs[3].options.length, 2);
  assert.equal(qs[3].correctAnswer, 'B. 呕血伴脾脏肿大');
  assert.deepEqual([...qs[3].correctLabels], ['B']);
  assert.equal(qs[4].correctAnswer, 'A. 呕血伴上腹痛');
  assert.equal(qs[4].analysis, '消化性溃疡常伴节律性上腹痛。');

  assert.equal(qs[5].type, '填空题');
  assert.match(qs[5].title, /____/);
  assert.equal(qs[5].correctAnswer, '60-100');
  assert.equal(qs[5].myAnswer, '60-100');
});

test('popup recognizes tk.ipmph.com as ipmph platform and shows button card', async () => {
  const state = loadPopup({ url: 'https://tk.ipmph.com/exam/a/exam/examTask/viewPaper?id=1' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.context.isSupportedPlatformPage('https://tk.ipmph.com/exam/a/exam/examTask/viewPaper?id=1', 'ipmph'), true);
  assert.ok(state.document.querySelector('button[data-platform="ipmph"]'));
  assert.match(state.document.querySelector('#page-detect-pill').textContent, /人卫题库/);
  assert.ok(state.document.querySelector('[data-platform-card="ipmph"]').classList.contains('is-current'));
});
