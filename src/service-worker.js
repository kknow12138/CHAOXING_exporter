import { DocxGenerator, processQuestionsWithVisionOcr, testVisionOcrConnection, fetchAvailableModels } from './background-deps.js';

let currentJob = {
  state: 'idle',
  stage: '',
  progress: null,
  stats: null,
  error: null,
  updatedAt: 0
};

function updateJob(patch) {
  currentJob = { ...currentJob, ...patch, updatedAt: Date.now() };
  try {
    chrome.runtime.sendMessage?.({ action: 'exportJobUpdate', job: currentJob })?.catch?.(() => {});
  } catch (error) {
    // Popup may be closed; ignore message broadcast errors.
  }
}

function bytesToBase64(bytes) {
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function downloadDocxData(data) {
  const generator = new DocxGenerator();
  const doc = await generator.generate(data);
  const blob = await generator.toBlob(doc);

  const arrayBuffer = await blob.arrayBuffer();
  const base64 = bytesToBase64(new Uint8Array(arrayBuffer));
  const dataUrl = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${base64}`;
  const filename = `${sanitizeFilename(data.title)}_${Date.now()}.docx`;

  await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: true
  });
}

async function downloadTextPayload(content, filename, mimeType) {
  const bytes = new TextEncoder().encode(String(content ?? ''));
  const base64 = bytesToBase64(bytes);
  const dataUrl = `data:${mimeType};charset=utf-8;base64,${base64}`;
  await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: true
  });
}

// 监听来自 popup 的消息
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'getExportJobStatus') {
    sendResponse({ success: true, job: currentJob });
    return false;
  }

  if (request.action === 'fetchVisionModels') {
    (async () => {
      try {
        const result = await fetchAvailableModels(request.ocrConfig);
        sendResponse({ success: true, ...result });
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  if (request.action === 'testVisionOcr') {
    (async () => {
      try {
        const result = await testVisionOcrConnection(request.ocrConfig);
        sendResponse({ success: true, reply: result.reply });
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  if (request.action === 'runVisionOcr') {
    (async () => {
      try {
        updateJob({ state: 'running', stage: 'ocr', progress: null, stats: null, error: null });
        const result = await processQuestionsWithVisionOcr(request.data, request.ocrConfig, {
          onProgress: (progress) => updateJob({ state: 'running', stage: 'ocr', progress })
        });
        updateJob({ state: 'done', stage: 'ocr', stats: result.stats });
        sendResponse({ success: true, data: result.data, stats: result.stats });
      } catch (error) {
        updateJob({ state: 'error', stage: 'ocr', error: error.message });
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  if (request.action === 'downloadTextFile') {
    (async () => {
      try {
        await downloadTextPayload(
          request.content,
          request.filename || `${sanitizeFilename(request.title)}.txt`,
          request.mimeType || 'text/plain'
        );
        sendResponse({ success: true });
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
    })();
    return true;
  }

  if (request.action === 'generateDocx') {
    (async () => {
      try {
        let exportData = request.data;
        let ocrStats = null;

        if (request.ocrConfig?.enabled) {
          updateJob({ state: 'running', stage: 'ocr', progress: null, stats: null, error: null });
          const ocrResult = await processQuestionsWithVisionOcr(exportData, request.ocrConfig, {
            onProgress: (progress) => updateJob({ state: 'running', stage: 'ocr', progress })
          });
          exportData = ocrResult.data;
          ocrStats = ocrResult.stats;
        }

        updateJob({ state: 'running', stage: 'docx', stats: ocrStats });
        await downloadDocxData(exportData);
        updateJob({ state: 'done', stage: 'docx', stats: ocrStats });

        sendResponse({ success: true, ocrStats });
      } catch (error) {
        console.error('生成 Word 文档失败:', error);
        updateJob({ state: 'error', error: error.message });
        sendResponse({ success: false, error: error.message });
      }
    })();

    return true; // 异步响应
  }
});

function sanitizeFilename(name) {
  return String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().substring(0, 100) || '题目';
}

console.log('题目导出助手 - 后台服务已启动');
