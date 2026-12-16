export const DEFAULT_OCR_CONFIG = {
  enabled: false,
  apiBaseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  mode: 'keep_both', // 'keep_both' | 'text_only'
  concurrency: 2,
  timeoutMs: 45000
};

export const OCR_STORAGE_KEY = 'visionOcrConfig';

const SECTION_LABELS = {
  title: '题干',
  option: '选项',
  myAnswer: '我的答案',
  answer: '参考答案',
  analysis: '答案解析'
};

export function normalizeChatCompletionsUrl(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请先填写大模型 API 地址（Base URL）');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    throw new Error('大模型 API 地址格式不正确，请填写完整的 http(s):// 地址');
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error('大模型 API 地址仅支持 http 或 https 协议');
  }
  if (/\/chat\/completions$/i.test(parsed.pathname)) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

export function normalizeModelsUrl(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请先填写大模型 API 地址（Base URL）');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    throw new Error('大模型 API 地址格式不正确，请填写完整的 http(s):// 地址');
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error('大模型 API 地址仅支持 http 或 https 协议');
  }
  const withoutChat = trimmed.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  return `${withoutChat}/models`;
}

export function isLikelyVisionModel(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (!id) return false;
  if (/(?:embed|embedding|whisper|tts|dall-e|moderation|rerank|bge-|audio|speech|realtime|transcribe)/i.test(id)) {
    return false;
  }
  return /(?:vision|vl\b|-vl|vl-|4o|gpt-4\.1|gpt-4\.5|gpt-5|o1|o3|o4|gemini|claude-3|claude-4|claude-sonnet-4|claude-opus-4|glm-4v|glm-4\.5v|glm-4\.6v|qvq|internvl|llava|minicpm-v|pixtral|llama-4|step-1v|step-1o|grok-2-vision|grok-3|grok-4|kimi-vl|moonshot-v1-.*vision|yi-vision|qwen2\.5-vl|qwen3-vl|qwen-vl|qwen-omni|omni|multimodal)/i.test(id);
}

function isNonChatUtilityModel(modelId) {
  return /(?:embed|embedding|whisper|tts|dall-e|moderation|rerank|bge-|transcribe|speech-to-text|text-to-speech)/i.test(String(modelId || ''));
}

function parseModelIdsFromPayload(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : [];

  const seen = new Set();
  const ids = [];
  for (const item of list) {
    const raw = typeof item === 'string'
      ? item
      : (item?.id || item?.name || item?.model || '');
    const normalized = String(raw || '').trim().replace(/^models\//, '');
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    ids.push(normalized);
  }
  return ids;
}

function isLocalOllamaUrl(url) {
  try {
    const parsed = new URL(url);
    return /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(parsed.hostname) || parsed.port === '11434';
  } catch (error) {
    return false;
  }
}

export async function fetchAvailableModels(config, fetchFn = fetch) {
  const endpoint = normalizeModelsUrl(config?.apiBaseUrl);
  const headers = { Accept: 'application/json' };
  const apiKey = String(config?.apiKey || '').trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const requestJson = async (url, reqHeaders = headers) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetchFn(url, {
        method: 'GET',
        headers: reqHeaders,
        signal: controller.signal
      });
      if (!response.ok) {
        let detail = '';
        try {
          const errJson = await response.json();
          detail = errJson?.error?.message || errJson?.message || '';
        } catch (e) {
          detail = await response.text().catch(() => '');
        }
        const local403 = response.status === 403 && isLocalOllamaUrl(url);
        const err = new Error(
          local403
            ? '本地 Ollama 拒绝了浏览器扩展请求 (403)，请按下方指引设置 OLLAMA_ORIGINS="*" 并重启 Ollama'
            : response.status === 401 || response.status === 403
              ? `拉取模型鉴权失败 (${response.status})，请检查 API Key${detail ? `：${String(detail).slice(0, 120)}` : ''}`
              : `拉取模型列表失败 (${response.status})${detail ? `：${String(detail).slice(0, 120)}` : ''}`
        );
        err.status = response.status;
        throw err;
      }
      return await response.json();
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new Error('拉取模型列表超时，请检查 API 地址与网络');
      }
      if (isLocalOllamaUrl(url) && /Failed to fetch|NetworkError|fetch failed/i.test(error?.message || '')) {
        throw new Error('无法连接本地 Ollama（11434 端口），请确认已安装并启动 Ollama');
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  };

  let payload;
  try {
    payload = await requestJson(endpoint);
  } catch (primaryError) {
    // 兼容本地 Ollama 等未开启 /v1/models 时的 /api/tags 接口
    const parsed = new URL(endpoint);
    const isLocalOrOllama = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(parsed.hostname) || parsed.port === '11434';
    if (isLocalOrOllama && primaryError.status !== 401 && primaryError.status !== 403) {
      try {
        payload = await requestJson(`${parsed.origin}/api/tags`, { Accept: 'application/json' });
      } catch (fallbackError) {
        throw primaryError;
      }
    } else {
      throw primaryError;
    }
  }

  const ids = parseModelIdsFromPayload(payload);
  if (ids.length === 0) {
    throw new Error('接口已响应，但未返回可用模型列表（可手动填写模型名称）');
  }

  const models = ids
    .map((id) => ({
      id,
      isVisionLikely: isLikelyVisionModel(id),
      isUtility: isNonChatUtilityModel(id)
    }))
    .sort((a, b) => {
      if (a.isVisionLikely !== b.isVisionLikely) return a.isVisionLikely ? -1 : 1;
      if (a.isUtility !== b.isUtility) return a.isUtility ? 1 : -1;
      return a.id.localeCompare(b.id);
    })
    .map(({ id, isVisionLikely }) => ({ id, isVisionLikely }));

  const visionCount = models.filter((m) => m.isVisionLikely).length;
  return {
    models,
    total: models.length,
    visionCount
  };
}

export function buildVisionPrompts(section = 'title') {
  const sectionLabel = SECTION_LABELS[section] || '题目';
  return {
    system: [
      '你是一个高精度的中文试卷与习题 OCR 识别助手。',
      '任务：将图片中的所有文字、选项、填空横线以及数学/物理/化学公式准确转换为纯文本。',
      '要求：',
      '1. 严格忠实于图片原文，逐字准确转录，严禁自行作答、推理、补全未出现的答案或添加额外解释。',
      '2. 数学、物理、化学公式请用规范清晰的行内 LaTeX（如 $x^2 + y^2 = 1$）或常见数学符号表达。',
      '3. 保留填空题的下划线或括号空位（如 ____ 或 ( )）。',
      '4. 如果图片主要是几何图、电路图、坐标图等非文字插图，仅提取图中的文字/符号标注；若完全无文字，请输出简洁的 [示意图：简短描述]。',
      '5. 直接输出识别后的正文，不要包含“图片中的文字是：”等任何前后缀说明，也不要使用 Markdown 代码块包裹。'
    ].join('\n'),
    user: `请识别这张试卷「${sectionLabel}」图片中的全部文字与公式并直接输出正文。`
  };
}

export function stripModelReasoning(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:text|markdown|latex)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function collectQuestionImages(questions) {
  const entries = [];
  const pushList = (question, section, images, option = null) => {
    if (!Array.isArray(images)) return;
    images.forEach((image, index) => {
      if (image && (image.dataUrl || image.src)) {
        entries.push({ question, section, option, image, index });
      }
    });
  };

  (questions || []).forEach((question) => {
    pushList(question, 'title', question.titleImages);
    (question.options || []).forEach((option) => pushList(question, 'option', option.images, option));
    (question.optionGroups || []).forEach((group) => {
      (group.options || []).forEach((option) => pushList(question, 'option', option.images, option));
    });
    pushList(question, 'myAnswer', question.myAnswerImages);
    pushList(question, 'answer', question.answerImages);
    pushList(question, 'analysis', question.analysisImages);
  });

  return entries;
}

export function bytesToBase64(bytes) {
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function normalizeImageBlobToDataUrl(blob, fallbackMime = 'image/png') {
  const rawMime = (blob.type || fallbackMime || 'image/png').split(';')[0].trim().toLowerCase();
  const isSafeVisionMime = /^image\/(png|jpeg|jpg|webp|gif)$/.test(rawMime);

  if (
    !isSafeVisionMime &&
    typeof createImageBitmap === 'function' &&
    typeof OffscreenCanvas === 'function'
  ) {
    try {
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width || 1, bitmap.height || 1);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
      const buf = await pngBlob.arrayBuffer();
      return `data:image/png;base64,${bytesToBase64(new Uint8Array(buf))}`;
    } catch (error) {
      // Fall back to original bytes below
    }
  }

  const buffer = await blob.arrayBuffer();
  const mime = rawMime.startsWith('image/') ? rawMime : 'image/png';
  return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`;
}

export async function fetchImageAsDataUrl(image, fetchFn = fetch) {
  if (!image) return null;
  if (typeof image.dataUrl === 'string' && image.dataUrl.startsWith('data:image/')) {
    return image.dataUrl;
  }
  const src = String(image.src || '').trim();
  if (!src) return null;
  if (src.startsWith('data:image/')) {
    return src;
  }
  if (src.startsWith('blob:')) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const credentials = /^https:\/\/rain-oplat\.xuetangx\.com\//i.test(src) ? 'omit' : 'include';
    const response = await fetchFn(src, { credentials, signal: controller.signal });
    if (!response.ok) {
      return null;
    }
    const contentType = (response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/')) {
      return null;
    }
    if (typeof response.blob === 'function') {
      const blob = await response.blob();
      return await normalizeImageBlobToDataUrl(blob, contentType || 'image/png');
    }
    const buffer = await response.arrayBuffer();
    const mime = contentType.startsWith('image/') ? contentType : 'image/png';
    return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`;
  } catch (error) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function recognizeImageWithVisionApi(dataUrl, config, section = 'title', fetchFn = fetch) {
  const endpoint = normalizeChatCompletionsUrl(config?.apiBaseUrl);
  const model = String(config?.model || '').trim();
  if (!model) {
    throw new Error('请先填写视觉模型名称（例如 gpt-4o-mini / qwen-vl-plus / gemini-2.5-flash）');
  }

  const prompts = buildVisionPrompts(section);
  const headers = {
    'Content-Type': 'application/json'
  };
  const apiKey = String(config?.apiKey || '').trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timeoutMs = Math.max(5000, Math.min(Number(config?.timeoutMs) || 45000, 120000));
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 1500,
        messages: [
          { role: 'system', content: prompts.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: prompts.user },
              { type: 'image_url', image_url: { url: dataUrl } }
            ]
          }
        ]
      })
    });

    if (!response.ok) {
      let detail = '';
      try {
        const errJson = await response.json();
        detail = errJson?.error?.message || errJson?.message || '';
      } catch (e) {
        detail = await response.text().catch(() => '');
      }
      const suffix = detail ? `：${String(detail).slice(0, 160)}` : '';
      if (response.status === 403 && isLocalOllamaUrl(endpoint)) {
        throw new Error('本地 Ollama 拒绝了扩展请求 (403)，请设置环境变量 OLLAMA_ORIGINS="*" 并重启 Ollama');
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(`视觉 API 鉴权失败 (${response.status})，请检查 API Key${suffix}`);
      }
      if (response.status === 404) {
        throw new Error(`视觉 API 地址或模型不存在 (404)${suffix}`);
      }
      if (response.status === 429) {
        throw new Error(`视觉 API 触发限流或配额不足 (429)${suffix}`);
      }
      throw new Error(`视觉 API 请求失败 (${response.status})${suffix}`);
    }

    const payload = await response.json();
    const rawContent = payload?.choices?.[0]?.message?.content;
    let text = '';
    if (typeof rawContent === 'string') {
      text = rawContent;
    } else if (Array.isArray(rawContent)) {
      text = rawContent
        .map((part) => (typeof part === 'string' ? part : part?.text || ''))
        .join('\n');
    }

    return stripModelReasoning(text);
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`视觉 API 识别超时（>${Math.round(timeoutMs / 1000)}秒）`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function testVisionOcrConnection(config, fetchFn = fetch) {
  // 1x1 白色 PNG 用于连通性测试，极低 Token 消耗
  const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  const endpoint = normalizeChatCompletionsUrl(config?.apiBaseUrl);
  const model = String(config?.model || '').trim();
  if (!model) {
    throw new Error('请填写模型名称');
  }
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = String(config?.apiKey || '').trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        max_tokens: 16,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Reply OK if you can see this image.' },
              { type: 'image_url', image_url: { url: samplePng } }
            ]
          }
        ]
      })
    });
    if (!response.ok) {
      if (response.status === 403 && isLocalOllamaUrl(endpoint)) {
        throw new Error('本地 Ollama 拒绝了扩展请求 (403)，请按下方指引设置 OLLAMA_ORIGINS="*" 并重启 Ollama');
      }
      let detail = '';
      try {
        const err = await response.json();
        detail = err?.error?.message || err?.message || '';
      } catch (e) {
        detail = await response.text().catch(() => '');
      }
      throw new Error(`连接失败 (${response.status})${detail ? `：${String(detail).slice(0, 140)}` : ''}`);
    }
    const payload = await response.json();
    const reply = payload?.choices?.[0]?.message?.content;
    return { ok: true, reply: typeof reply === 'string' ? reply.trim() : 'OK' };
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('连接超时，请检查 API 地址与网络');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function isPlaceholderText(text, placeholders) {
  const normalized = String(text ?? '').trim();
  if (!normalized) return true;
  if (placeholders.includes(normalized)) return true;
  return /^(?:\[图片\]\s*)+$/.test(normalized);
}

function mergeOcrIntoText(originalText, images, placeholders = ['图片题目', '[图片]']) {
  const texts = (images || [])
    .map((img) => String(img?.ocrText || '').trim())
    .filter(Boolean);
  if (texts.length === 0) {
    return originalText;
  }

  const raw = originalText === undefined || originalText === null ? '' : String(originalText);
  if (isPlaceholderText(raw, placeholders)) {
    return texts.join('\n');
  }

  if (raw.includes('[图片]')) {
    let idx = 0;
    let replaced = raw.replace(/\[图片\]/g, () => (idx < texts.length ? texts[idx++] : '[图片]'));
    if (idx < texts.length) {
      replaced = `${replaced}\n${texts.slice(idx).join('\n')}`;
    }
    return replaced.trim();
  }

  const missing = texts.filter((t) => !raw.includes(t));
  if (missing.length === 0) {
    return raw;
  }
  return `${raw}\n${missing.join('\n')}`.trim();
}

function escapeSimpleHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mergeOcrIntoHtml(originalHtml, images, mode) {
  if (!originalHtml) return originalHtml;
  const recognized = (images || []).filter((img) => String(img?.ocrText || '').trim());
  if (recognized.length === 0) return originalHtml;

  let html = String(originalHtml);
  if (mode === 'text_only') {
    for (const img of recognized) {
      const escapedSrc = String(img.src || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const replacement = `<span class="ocr-inline">${escapeSimpleHtml(img.ocrText)}</span>`;
      if (escapedSrc) {
        html = html.replace(new RegExp(`<img\\b[^>]*\\bsrc=["']${escapedSrc}["'][^>]*>`, 'gi'), replacement);
      }
    }
    return html;
  }

  const blocks = recognized
    .map((img) => `<div class="ocr-text">${escapeSimpleHtml(img.ocrText)}</div>`)
    .join('');
  return `${html}${blocks}`;
}

function filterImagesByMode(images, mode) {
  if (!Array.isArray(images)) return images;
  if (mode !== 'text_only') return images;
  // 仅保留识别失败的图片，已成功识别为文字的图片在 text_only 模式下不重复展示
  return images.filter((img) => !String(img?.ocrText || '').trim());
}

export function applyOcrResultsToQuestions(questions, ocrByKey, mode = 'keep_both') {
  const annotate = (images) => (images || []).map((img) => {
    const key = img?.src || img?.dataUrl || '';
    const ocrText = key && ocrByKey.has(key) ? ocrByKey.get(key) : (img?.ocrText || '');
    return ocrText ? { ...img, ocrText } : { ...img };
  });

  return (questions || []).map((q) => {
    const titleImages = annotate(q.titleImages);
    const myAnswerImages = annotate(q.myAnswerImages);
    const answerImages = annotate(q.answerImages);
    const analysisImages = annotate(q.analysisImages);

    const options = (q.options || []).map((opt) => {
      const optImages = annotate(opt.images);
      return {
        ...opt,
        text: mergeOcrIntoText(opt.text, optImages, ['图片选项', '[图片]']),
        html: mergeOcrIntoHtml(opt.html, optImages, mode),
        images: filterImagesByMode(optImages, mode)
      };
    });

    const optionGroups = (q.optionGroups || []).map((group) => ({
      ...group,
      options: (group.options || []).map((opt) => {
        const optImages = annotate(opt.images);
        return {
          ...opt,
          text: mergeOcrIntoText(opt.text, optImages, ['图片选项', '[图片]']),
          html: mergeOcrIntoHtml(opt.html, optImages, mode),
          images: filterImagesByMode(optImages, mode)
        };
      })
    }));

    const mergedAnswer = mergeOcrIntoText(
      q.answer !== undefined && q.answer !== null && q.answer !== '' ? q.answer : q.correctAnswer,
      answerImages,
      ['[图片]']
    );
    const hasCorrectField = q.correctAnswer !== undefined && q.correctAnswer !== null && q.correctAnswer !== '';
    const mergedCorrectAnswer = hasCorrectField
      ? mergeOcrIntoText(q.correctAnswer, answerImages, ['[图片]'])
      : (answerImages.some((i) => i.ocrText) ? mergedAnswer : q.correctAnswer);

    return {
      ...q,
      title: mergeOcrIntoText(q.title, titleImages, ['图片题目', '[图片]']),
      titleHtml: mergeOcrIntoHtml(q.titleHtml, titleImages, mode),
      titleImages: filterImagesByMode(titleImages, mode),
      options,
      optionGroups,
      myAnswer: mergeOcrIntoText(q.myAnswer, myAnswerImages, ['[图片]']),
      myAnswerHtml: mergeOcrIntoHtml(q.myAnswerHtml, myAnswerImages, mode),
      myAnswerImages: filterImagesByMode(myAnswerImages, mode),
      correctAnswer: mergedCorrectAnswer,
      answer: mergedAnswer,
      answerHtml: mergeOcrIntoHtml(q.answerHtml, answerImages, mode),
      answerImages: filterImagesByMode(answerImages, mode),
      analysis: mergeOcrIntoText(q.analysis, analysisImages, ['[图片]']),
      analysisHtml: mergeOcrIntoHtml(q.analysisHtml, analysisImages, mode),
      analysisImages: filterImagesByMode(analysisImages, mode)
    };
  });
}

export async function processQuestionsWithVisionOcr(data, config, options = {}) {
  const mergedConfig = { ...DEFAULT_OCR_CONFIG, ...(config || {}) };
  const fetchFn = options.fetch || fetch;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  const allEntries = collectQuestionImages(data?.questions || []);
  const uniqueTasks = [];
  const seenKeys = new Set();
  for (const entry of allEntries) {
    const key = entry.image.src || entry.image.dataUrl;
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniqueTasks.push({ key, image: entry.image, section: entry.section });
  }

  if (uniqueTasks.length === 0) {
    return {
      data,
      stats: { total: 0, unique: 0, succeeded: 0, failed: 0, errors: [] }
    };
  }

  const ocrByKey = new Map();
  const dataUrlByKey = new Map();
  const errors = [];
  let done = 0;
  let succeeded = 0;
  let failed = 0;
  let cursor = 0;

  onProgress({ done: 0, total: uniqueTasks.length, succeeded: 0, failed: 0 });

  const workerCount = Math.max(1, Math.min(Number(mergedConfig.concurrency) || 2, 5, uniqueTasks.length));

  const runWorker = async () => {
    while (cursor < uniqueTasks.length) {
      const task = uniqueTasks[cursor++];
      try {
        const dataUrl = await fetchImageAsDataUrl(task.image, fetchFn);
        if (!dataUrl) {
          throw new Error('图片下载失败，无法送入视觉模型');
        }
        dataUrlByKey.set(task.key, dataUrl);
        const text = await recognizeImageWithVisionApi(dataUrl, mergedConfig, task.section, fetchFn);
        if (text) {
          ocrByKey.set(task.key, text);
          succeeded += 1;
        } else {
          failed += 1;
        }
      } catch (error) {
        failed += 1;
        errors.push({ src: task.key, message: error?.message || String(error) });
      } finally {
        done += 1;
        onProgress({ done, total: uniqueTasks.length, succeeded, failed });
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  // 把后台成功下载并转好的 dataUrl 也保留下来，供 Word/HTML 复用避免重复拉图
  for (const entry of allEntries) {
    const key = entry.image.src || entry.image.dataUrl;
    if (key && !entry.image.dataUrl && dataUrlByKey.has(key)) {
      entry.image.dataUrl = dataUrlByKey.get(key);
    }
  }

  const enrichedQuestions = applyOcrResultsToQuestions(
    data.questions,
    ocrByKey,
    mergedConfig.mode || 'keep_both'
  );

  return {
    data: {
      ...data,
      questions: enrichedQuestions,
      ocrStats: { total: allEntries.length, unique: uniqueTasks.length, succeeded, failed }
    },
    stats: { total: allEntries.length, unique: uniqueTasks.length, succeeded, failed, errors }
  };
}
