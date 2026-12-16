import { DocxGenerator, processQuestionsWithVisionOcr, testVisionOcrConnection, fetchAvailableModels } from './background-deps.js';

const JOB_STORAGE_KEY = 'exportJobState';

let currentJob = {
  state: 'idle',
  platform: '',
  format: '',
  totalQuestions: 0,
  stage: '',
  message: '',
  percent: 0,
  progress: null,
  stats: null,
  error: null,
  startedAt: 0,
  updatedAt: 0
};

function persistJobState(job) {
  try {
    chrome.storage?.local?.set?.({ [JOB_STORAGE_KEY]: job })?.catch?.(() => {});
  } catch (error) {
    // Ignore storage write failures in restricted contexts.
  }
}

function updateJob(patch) {
  currentJob = { ...currentJob, ...patch, updatedAt: Date.now() };
  persistJobState(currentJob);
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
    if (currentJob.state !== 'idle' || !chrome.storage?.local?.get) {
      sendResponse({ success: true, job: currentJob });
      return false;
    }
    (async () => {
      try {
        const stored = await chrome.storage.local.get([JOB_STORAGE_KEY]);
        const savedJob = stored?.[JOB_STORAGE_KEY];
        if (savedJob && typeof savedJob === 'object') {
          currentJob = { ...currentJob, ...savedJob };
        }
        sendResponse({ success: true, job: currentJob });
      } catch (error) {
        sendResponse({ success: true, job: currentJob });
      }
    })();
    return true;
  }

  if (request.action === 'syncExportJob') {
    if (request.job && typeof request.job === 'object') {
      updateJob(request.job);
    }
    sendResponse({ success: true, job: currentJob });
    return false;
  }

  if (request.action === 'clearExportJob') {
    currentJob = {
      state: 'idle',
      platform: '',
      format: '',
      totalQuestions: 0,
      stage: '',
      message: '',
      percent: 0,
      progress: null,
      stats: null,
      error: null,
      startedAt: 0,
      updatedAt: Date.now()
    };
    persistJobState(currentJob);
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
        const totalQuestions = request.data?.totalCount || request.data?.questions?.length || 0;
        const platform = request.platformLabel || request.data?.platform || '';
        updateJob({
          state: 'running',
          platform,
          format: request.format || '',
          totalQuestions,
          stage: 'ocr',
          message: '正在调用视觉大模型识别图片文字...',
          percent: 30,
          progress: null,
          stats: null,
          error: null,
          startedAt: currentJob.startedAt || Date.now()
        });
        const result = await processQuestionsWithVisionOcr(request.data, request.ocrConfig, {
          onProgress: (progress) => {
            const pct = progress?.total ? 30 + Math.round((progress.done / progress.total) * 55) : 35;
            updateJob({
              state: 'running',
              stage: 'ocr',
              percent: pct,
              message: progress?.total ? `正在识别图片文字 ${progress.done}/${progress.total}...` : '正在识别图片文字...',
              progress
            });
          }
        });
        updateJob({
          state: 'running',
          stage: 'export',
          percent: 90,
          message: '图片识别完成，正在保存文件...',
          stats: result.stats
        });
        sendResponse({ success: true, data: result.data, stats: result.stats });
      } catch (error) {
        updateJob({ state: 'error', stage: 'ocr', message: error.message, error: error.message });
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
        const totalQuestions = exportData?.totalCount || exportData?.questions?.length || 0;
        const platform = request.platformLabel || exportData?.platform || '';

        if (request.ocrConfig?.enabled) {
          updateJob({
            state: 'running',
            platform,
            format: 'docx',
            totalQuestions,
            stage: 'ocr',
            message: '正在调用视觉大模型识别图片文字...',
            percent: 30,
            progress: null,
            stats: null,
            error: null,
            startedAt: currentJob.startedAt || Date.now()
          });
          const ocrResult = await processQuestionsWithVisionOcr(exportData, request.ocrConfig, {
            onProgress: (progress) => {
              const pct = progress?.total ? 30 + Math.round((progress.done / progress.total) * 55) : 35;
              updateJob({
                state: 'running',
                stage: 'ocr',
                percent: pct,
                message: progress?.total ? `正在识别图片文字 ${progress.done}/${progress.total}...` : '正在识别图片文字...',
                progress
              });
            }
          });
          exportData = ocrResult.data;
          ocrStats = ocrResult.stats;
        }

        updateJob({
          state: 'running',
          platform,
          format: 'docx',
          totalQuestions,
          stage: 'docx',
          percent: 90,
          message: '正在生成 Word 文档...',
          stats: ocrStats,
          error: null
        });
        await downloadDocxData(exportData);
        updateJob({
          state: 'done',
          platform,
          format: 'docx',
          totalQuestions,
          stage: 'done',
          percent: 100,
          message: `${platform || '题目'}导出完成（共 ${totalQuestions} 题）`,
          stats: ocrStats,
          error: null
        });

        sendResponse({ success: true, ocrStats });
      } catch (error) {
        console.error('生成 Word 文档失败:', error);
        updateJob({ state: 'error', message: error.message, error: error.message });
        sendResponse({ success: false, error: error.message });
      }
    })();

    return true; // 异步响应
  }
});

function sanitizeFilename(name) {
  return String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().substring(0, 100) || '题目';
}

console.log('KK 星题目导出助手 - 后台服务已启动');
