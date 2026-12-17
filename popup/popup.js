const platformConfigs = {
  chaoxing: {
    name: '学习通',
    hosts: ['chaoxing.com'],
    pageHint: '请在学习通的考试、作业或测验页面使用此按钮'
  },
  yuketang: {
    name: '雨课堂',
    hosts: ['yuketang.cn', 'changjiang-exam.yuketang.cn'],
    pageHint: '请在雨课堂的试卷或考试结果页面使用此按钮'
  },
  ketangpai: {
    name: '课堂派',
    hosts: ['ketangpai.com'],
    pageHint: '请在课堂派的测试或作业详情页面使用此按钮'
  },
  zhihuishu: {
    name: '智慧树',
    hosts: ['zhihuishu.com'],
    pageHint: '请在智慧树的考试、作业或试卷页面使用此按钮'
  },
  icve: {
    name: '智慧职教',
    pageHint: '请在智慧职教学习空间打开已批改的作业详情，再导出'
  },
  ipmph: {
    name: '人卫题库',
    hosts: ['ipmph.com'],
    pageHint: '请在人卫题库（tk.ipmph.com）的试卷查看、作业或错题页面使用此按钮'
  }
};

const OCR_STORAGE_KEY = 'visionOcrConfig';
const OCR_PRESETS = {
  openai: { apiBaseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  dashscope: { apiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-plus' },
  gemini: { apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  zhipu: { apiBaseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash' },
  siliconflow: { apiBaseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  ollama: { apiBaseUrl: 'http://localhost:11434/v1', model: 'qwen2.5vl' }
};

let currentOcrConfig = {
  enabled: false,
  apiBaseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  mode: 'keep_both'
};

const JOB_STORAGE_KEY = 'exportJobState';
const JOB_RUNNING_TTL_MS = 5 * 60 * 1000;

document.querySelectorAll('.platform-btn').forEach((button) => {
  button.addEventListener('click', () => {
    handlePlatformExtract(button.dataset.platform);
  });
});

initStandaloneWindow();
initPopupNavigation();
initVisionOcrPanel();
listenBackgroundJobUpdates();
restoreSavedJobState();
detectCurrentTabPlatform();

function isStandaloneWindow() {
  try {
    return new URLSearchParams(location.search || '').get('standalone') === '1';
  } catch (error) {
    return false;
  }
}

function getInitialStandaloneTabId() {
  try {
    const raw = new URLSearchParams(location.search || '').get('tabId');
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch (error) {
    return null;
  }
}

async function resolveTargetTab() {
  if (!isStandaloneWindow()) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  }

  // 独立窗口模式下，优先获取最近活跃的普通浏览器窗口里的活动标签页
  if (chrome?.windows?.getLastFocused) {
    try {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'], populate: true });
      const active = (win?.tabs || []).find((t) => t.active && t.url && !t.url.startsWith('chrome-extension://'));
      if (active) return active;
    } catch (error) {
      // 回退至 tabs.query
    }
  }

  if (chrome?.tabs?.query) {
    try {
      const normalTabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
      const matched = (normalTabs || []).find((t) => t.url && !t.url.startsWith('chrome-extension://'));
      if (matched) return matched;
    } catch (error) {
      // 回退至初始 tabId
    }
  }

  const initialId = getInitialStandaloneTabId();
  if (initialId && chrome?.tabs?.get) {
    try {
      return await chrome.tabs.get(initialId);
    } catch (error) {
      return null;
    }
  }

  return null;
}

function initStandaloneWindow() {
  const popoutBtn = document.getElementById('popout-btn');
  const standalonePill = document.getElementById('standalone-pill');
  const standalone = isStandaloneWindow();

  if (standalone) {
    document.body?.classList?.add('is-standalone');
    popoutBtn?.classList?.add('hidden');
    standalonePill?.classList?.remove('hidden');

    if (chrome?.tabs?.onActivated?.addListener) {
      chrome.tabs.onActivated.addListener(() => detectCurrentTabPlatform());
    }
    if (chrome?.tabs?.onUpdated?.addListener) {
      chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
        if (changeInfo?.url || changeInfo?.status === 'complete') {
          detectCurrentTabPlatform();
        }
      });
    }
    return;
  }

  popoutBtn?.addEventListener('click', async () => {
    try {
      const tab = await resolveTargetTab();
      const baseUrl = chrome?.runtime?.getURL
        ? chrome.runtime.getURL('popup/popup.html')
        : 'popup/popup.html';
      const query = tab?.id ? `?standalone=1&tabId=${tab.id}` : '?standalone=1';
      if (chrome?.windows?.create) {
        await chrome.windows.create({
          url: `${baseUrl}${query}`,
          type: 'popup',
          width: 430,
          height: 670,
          focused: true
        });
        window.close?.();
      }
    } catch (error) {
      const statusDiv = document.getElementById('status');
      if (statusDiv) {
        statusDiv.textContent = '无法打开独立窗口: ' + error.message;
        statusDiv.className = 'status error';
      }
    }
  });
}

function switchPopupTab(tabName) {
  const buttons = Array.from(document.querySelectorAll('.tab-btn[data-tab]'));
  const panels = Array.from(document.querySelectorAll('.tab-panel'));
  const footerGuideBtn = document.getElementById('footer-guide-btn');

  buttons.forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  panels.forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });

  if (footerGuideBtn) {
    footerGuideBtn.textContent = tabName === 'guide' ? '返回导出' : '查看指南';
  }
}

function initPopupNavigation() {
  document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchPopupTab(btn.dataset.tab));
  });

  const footerGuideBtn = document.getElementById('footer-guide-btn');
  footerGuideBtn?.addEventListener('click', () => {
    const isGuideOpen = document.getElementById('tab-guide')?.classList.contains('active');
    switchPopupTab(isGuideOpen ? 'export' : 'guide');
  });

  const syncFormatSelection = () => {
    document.querySelectorAll('.format-option').forEach((label) => {
      const input = label.querySelector('input[name="export-format"]');
      label.classList.toggle('selected', Boolean(input?.checked));
    });
  };
  document.querySelectorAll('input[name="export-format"]').forEach((input) => {
    input.addEventListener('change', syncFormatSelection);
  });
  syncFormatSelection();
}

function detectCurrentTabPlatform() {
  if (!chrome?.tabs?.query) return;
  resolveTargetTab().then((tab) => {
    const pill = document.getElementById('page-detect-pill');
    const matched = tab?.url
      ? Object.keys(platformConfigs).find((key) => isSupportedPlatformPage(tab.url, key))
      : null;

    if (pill) {
      if (matched) {
        pill.textContent = `已识别：${platformConfigs[matched].name}`;
        pill.classList.remove('hidden');
      } else {
        pill.classList.add('hidden');
      }
    }

    document.querySelectorAll('.platform-card[data-platform-card]').forEach((card) => {
      card.classList.toggle('is-current', Boolean(matched && card.dataset.platformCard === matched));
    });
  }).catch(() => {
    // 非关键检测，静默忽略
  });
}

function initVisionOcrPanel() {
  const enabledInput = document.getElementById('ocr-enabled');
  const toggleBtn = document.getElementById('ocr-toggle-btn');
  const settingsBox = document.getElementById('ocr-settings');
  const presetSelect = document.getElementById('ocr-preset');
  const baseUrlInput = document.getElementById('ocr-base-url');
  const apiKeyInput = document.getElementById('ocr-api-key');
  const keyToggleBtn = document.getElementById('ocr-key-toggle');
  const modelInput = document.getElementById('ocr-model');
  const fetchModelsBtn = document.getElementById('ocr-fetch-models-btn');
  const modelPicker = document.getElementById('ocr-model-picker');
  const modelCount = document.getElementById('ocr-model-count');
  const visionOnlyCheckbox = document.getElementById('ocr-vision-only');
  const modelSelect = document.getElementById('ocr-model-select');
  const modeSelect = document.getElementById('ocr-mode');
  const saveBtn = document.getElementById('ocr-save-btn');
  const testBtn = document.getElementById('ocr-test-btn');
  const msgBox = document.getElementById('ocr-msg');
  const ollamaGuide = document.getElementById('ollama-guide');

  if (!enabledInput || !settingsBox) return;

  const isLocalEndpoint = (url) => {
    const val = String(url || '').trim();
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?/i.test(val) || /:11434(?:\/|$)/.test(val);
  };

  const syncOllamaGuideVisibility = () => {
    if (!ollamaGuide) return;
    const isOllama = presetSelect?.value === 'ollama' || isLocalEndpoint(baseUrlInput?.value);
    ollamaGuide.classList.toggle('hidden', !isOllama);
  };

  if (ollamaGuide) {
    const osBtns = Array.from(ollamaGuide.querySelectorAll('.os-btn[data-os]'));
    const switchGuideOs = (os) => {
      osBtns.forEach((b) => b.classList.toggle('active', b.dataset.os === os));
      ollamaGuide.querySelectorAll('[data-os-only]').forEach((el) => {
        el.classList.toggle('hidden', el.dataset.osOnly !== os);
      });
    };
    osBtns.forEach((btn) => {
      btn.addEventListener('click', () => switchGuideOs(btn.dataset.os));
    });
    const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent || '');
    switchGuideOs(isWin ? 'win' : 'mac');

    ollamaGuide.querySelectorAll('.copy-btn[data-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const text = btn.dataset.copy || '';
        if (!text) return;
        try {
          if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select?.();
            document.execCommand?.('copy');
            document.body.removeChild(ta);
          }
          const orig = btn.textContent;
          btn.textContent = '已复制';
          setTimeout(() => { btn.textContent = orig; }, 1500);
        } catch (error) {
          showMsg(`请手动复制命令：${text}`, false);
        }
      });
    });
  }

  let fetchedModels = [];

  const renderModelSelect = () => {
    if (!modelSelect || !modelPicker) return;
    if (fetchedModels.length === 0) {
      modelPicker.classList.add('hidden');
      return;
    }

    const visionOnly = Boolean(visionOnlyCheckbox?.checked);
    const visionModels = fetchedModels.filter((m) => m.isVisionLikely);
    const otherModels = visionOnly ? [] : fetchedModels.filter((m) => !m.isVisionLikely);
    const shownCount = visionModels.length + otherModels.length;

    if (modelCount) {
      modelCount.textContent = visionModels.length > 0
        ? `共 ${fetchedModels.length} 个模型（视觉推荐 ${visionModels.length}）`
        : `共获取 ${fetchedModels.length} 个可用模型`;
    }

    const currentVal = (modelInput?.value || '').trim();
    const buildOptions = (items) => items.map((item) => {
      const selected = item.id === currentVal ? ' selected' : '';
      return `<option value="${escHtml(item.id)}"${selected}>${escHtml(item.id)}</option>`;
    }).join('');

    let optionsHtml = `<option value="">-- 请从以下 ${shownCount} 个模型中选择 --</option>`;
    if (visionModels.length > 0 && otherModels.length > 0) {
      optionsHtml += `<optgroup label="推荐视觉 / 多模态模型 (${visionModels.length})">${buildOptions(visionModels)}</optgroup>`;
      optionsHtml += `<optgroup label="其他可用模型 (${otherModels.length})">${buildOptions(otherModels)}</optgroup>`;
    } else if (visionModels.length > 0) {
      optionsHtml += buildOptions(visionModels);
    } else {
      optionsHtml += buildOptions(otherModels);
    }

    modelSelect.innerHTML = optionsHtml;
    if (currentVal && fetchedModels.some((m) => m.id === currentVal) && (!visionOnly || visionModels.some((m) => m.id === currentVal))) {
      modelSelect.value = currentVal;
    }
    modelPicker.classList.remove('hidden');
  };

  const showMsg = (text, ok = true) => {
    if (!msgBox) return;
    msgBox.textContent = text;
    msgBox.className = `ocr-msg ${ok ? 'ok' : 'err'}`;
  };

  const renderConfig = (cfg) => {
    currentOcrConfig = { ...currentOcrConfig, ...(cfg || {}) };
    enabledInput.checked = Boolean(currentOcrConfig.enabled);
    if (baseUrlInput) baseUrlInput.value = currentOcrConfig.apiBaseUrl || '';
    if (apiKeyInput) apiKeyInput.value = currentOcrConfig.apiKey || '';
    if (modelInput) modelInput.value = currentOcrConfig.model || '';
    if (modeSelect) modeSelect.value = currentOcrConfig.mode || 'keep_both';
    if (presetSelect) {
      const matchedPreset = Object.entries(OCR_PRESETS).find(([, p]) => p.apiBaseUrl === (currentOcrConfig.apiBaseUrl || ''));
      presetSelect.value = matchedPreset ? matchedPreset[0] : 'custom';
    }
    syncOllamaGuideVisibility();
    updateOcrBadge();
  };

  const readFormConfig = () => ({
    enabled: Boolean(enabledInput.checked),
    apiBaseUrl: (baseUrlInput?.value || '').trim(),
    apiKey: (apiKeyInput?.value || '').trim(),
    model: (modelInput?.value || '').trim(),
    mode: modeSelect?.value || 'keep_both'
  });

  const persistConfig = async (cfg) => {
    currentOcrConfig = { ...currentOcrConfig, ...cfg };
    updateOcrBadge();
    if (chrome?.storage?.local?.set) {
      await chrome.storage.local.set({ [OCR_STORAGE_KEY]: currentOcrConfig });
    }
  };

  toggleBtn?.addEventListener('click', () => {
    switchPopupTab('ocr');
  });

  keyToggleBtn?.addEventListener('click', () => {
    if (!apiKeyInput) return;
    const isHidden = apiKeyInput.type === 'password';
    apiKeyInput.type = isHidden ? 'text' : 'password';
    keyToggleBtn.textContent = isHidden ? '隐藏' : '显示';
  });

  enabledInput.addEventListener('change', async () => {
    const next = readFormConfig();
    if (next.enabled && (!next.apiBaseUrl || !next.model)) {
      switchPopupTab('ocr');
      showMsg('请先填写视觉模型 API 地址和模型名称，然后保存', false);
    }
    await persistConfig(next);
  });

  presetSelect?.addEventListener('change', () => {
    const preset = OCR_PRESETS[presetSelect.value];
    if (preset) {
      if (baseUrlInput) baseUrlInput.value = preset.apiBaseUrl;
      if (modelInput) modelInput.value = preset.model;
      fetchedModels = [];
      renderModelSelect();
    }
    syncOllamaGuideVisibility();
  });

  baseUrlInput?.addEventListener('input', () => {
    syncOllamaGuideVisibility();
  });

  visionOnlyCheckbox?.addEventListener('change', () => {
    renderModelSelect();
  });

  modelSelect?.addEventListener('change', () => {
    const chosen = (modelSelect.value || '').trim();
    if (!chosen || !modelInput) return;
    modelInput.value = chosen;
    showMsg(`已选择模型：${chosen}（点击「保存配置」生效）`, true);
  });

  fetchModelsBtn?.addEventListener('click', async () => {
    const cfg = readFormConfig();
    if (!cfg.apiBaseUrl) {
      showMsg('请先填写 API Base URL，再拉取可用模型', false);
      return;
    }
    fetchModelsBtn.disabled = true;
    const origText = fetchModelsBtn.textContent;
    fetchModelsBtn.textContent = '拉取中...';
    showMsg('正在从 API 源获取可用模型列表...', true);
    try {
      await ensureApiOriginPermission(cfg.apiBaseUrl);
      const resp = await chrome.runtime.sendMessage({
        action: 'fetchVisionModels',
        ocrConfig: { apiBaseUrl: cfg.apiBaseUrl, apiKey: cfg.apiKey }
      });
      if (!resp?.success) {
        throw new Error(resp?.error || '拉取模型列表失败');
      }
      fetchedModels = Array.isArray(resp.models) ? resp.models : [];
      if (visionOnlyCheckbox) {
        visionOnlyCheckbox.checked = false;
      }
      renderModelSelect();
      const firstRecommended = fetchedModels.find((m) => m.isVisionLikely)?.id || fetchedModels[0]?.id;
      if (modelInput && !modelInput.value.trim() && firstRecommended) {
        modelInput.value = firstRecommended;
        if (modelSelect) modelSelect.value = firstRecommended;
      }
      showMsg(
        `已拉取 ${resp.total} 个模型${resp.visionCount ? `，其中 ${resp.visionCount} 个视觉/多模态模型已置顶` : ''}`,
        true
      );
    } catch (error) {
      showMsg(error.message || '拉取模型列表失败', false);
    } finally {
      fetchModelsBtn.disabled = false;
      fetchModelsBtn.textContent = origText;
    }
  });

  saveBtn?.addEventListener('click', async () => {
    try {
      const cfg = readFormConfig();
      if (!cfg.apiBaseUrl || !cfg.model) {
        showMsg('请填写完整的 API Base URL 和模型名称', false);
        return;
      }
      await ensureApiOriginPermission(cfg.apiBaseUrl);
      await persistConfig(cfg);
      showMsg(
        cfg.enabled
          ? '配置已保存，视觉识图已处于启用状态'
          : '配置已保存到本地（可在「题目导出」页开启识图开关）',
        true
      );
    } catch (error) {
      showMsg(error.message || '保存配置失败', false);
    }
  });

  testBtn?.addEventListener('click', async () => {
    const cfg = readFormConfig();
    if (!cfg.apiBaseUrl || !cfg.model) {
      showMsg('请先填写 API Base URL 和模型名称', false);
      return;
    }
    testBtn.disabled = true;
    showMsg('正在测试视觉模型连通性...', true);
    try {
      await ensureApiOriginPermission(cfg.apiBaseUrl);
      const resp = await chrome.runtime.sendMessage({
        action: 'testVisionOcr',
        ocrConfig: cfg
      });
      if (!resp?.success) {
        throw new Error(resp?.error || '测试失败');
      }
      await persistConfig(cfg);
      showMsg(`连接成功（模型响应：${resp.reply || 'OK'}）`, true);
    } catch (error) {
      showMsg(error.message || '连接测试失败', false);
    } finally {
      testBtn.disabled = false;
    }
  });

  if (chrome?.storage?.local?.get) {
    chrome.storage.local.get([OCR_STORAGE_KEY]).then((result) => {
      if (result && result[OCR_STORAGE_KEY]) {
        renderConfig(result[OCR_STORAGE_KEY]);
      } else {
        renderConfig(currentOcrConfig);
      }
    }).catch(() => renderConfig(currentOcrConfig));
  } else {
    renderConfig(currentOcrConfig);
  }
}

function updateOcrBadge() {
  const badge = document.getElementById('ocr-badge');
  if (!badge) return;
  if (currentOcrConfig.enabled) {
    badge.textContent = currentOcrConfig.model || '已启用';
    badge.className = 'ocr-badge active';
  } else {
    badge.textContent = '未启用';
    badge.className = 'ocr-badge';
  }
}

function getActiveOcrConfig() {
  const enabledEl = document.getElementById('ocr-enabled');
  const baseUrlEl = document.getElementById('ocr-base-url');
  const apiKeyEl = document.getElementById('ocr-api-key');
  const modelEl = document.getElementById('ocr-model');
  const modeEl = document.getElementById('ocr-mode');
  const enabled = enabledEl ? Boolean(enabledEl.checked) : Boolean(currentOcrConfig.enabled);
  if (!enabled) {
    return { ...currentOcrConfig, enabled: false };
  }
  return {
    enabled: true,
    apiBaseUrl: (baseUrlEl?.value || currentOcrConfig.apiBaseUrl || '').trim(),
    apiKey: (apiKeyEl?.value || currentOcrConfig.apiKey || '').trim(),
    model: (modelEl?.value || currentOcrConfig.model || '').trim(),
    mode: modeEl?.value || currentOcrConfig.mode || 'keep_both'
  };
}

async function ensureApiOriginPermission(apiBaseUrl) {
  if (!chrome?.permissions?.request || !apiBaseUrl) return;
  try {
    const parsed = new URL(apiBaseUrl);
    if (!/^https?:$/i.test(parsed.protocol)) return;
    const originPattern = `${parsed.origin}/*`;
    const has = chrome.permissions.contains
      ? await chrome.permissions.contains({ origins: [originPattern] })
      : false;
    if (!has) {
      await chrome.permissions.request({ origins: [originPattern] });
    }
  } catch (error) {
    // 非关键错误：若目标 API 支持 CORS 仍可正常调用
  }
}

function setProgressBar(visible, percent = 0, label = '') {
  const wrap = document.getElementById('progress-wrap');
  const labelEl = document.getElementById('progress-label');
  const pctEl = document.getElementById('progress-percent');
  const fillEl = document.getElementById('progress-fill');
  if (!wrap) return;
  if (!visible) {
    wrap.classList.add('hidden');
    return;
  }
  const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  wrap.classList.remove('hidden');
  if (labelEl) labelEl.textContent = label || '正在处理...';
  if (pctEl) pctEl.textContent = `${clamped}%`;
  if (fillEl) fillEl.style.width = `${clamped}%`;
}

function persistLocalJobState(jobPatch) {
  if (!chrome?.storage?.local?.set) return;
  const payload = { ...jobPatch, updatedAt: Date.now() };
  try {
    chrome.storage.local.set({ [JOB_STORAGE_KEY]: payload }).catch?.(() => {});
  } catch (error) {
    // 非关键持久化，静默忽略
  }
}

function formatJobTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  } catch (error) {
    return '';
  }
}

function renderCompletedResultCard(resultDiv, { platformLabel, totalCount, ocrStats, exportFormat, updatedAt, restored = false }) {
  if (!resultDiv) return;
  const ocrLine = ocrStats && ocrStats.unique > 0
    ? `<p>✓ 图片转文字: 成功 ${ocrStats.succeeded}/${ocrStats.unique} 张${ocrStats.failed ? `（${ocrStats.failed} 张保留原图）` : ''}</p>`
    : '';
  const doneText = exportFormat === 'html'
    ? 'HTML 网页已生成并下载，可打开后打印为 PDF'
    : exportFormat === 'md'
      ? 'Markdown 文档已生成并下载'
      : 'Word 文档已生成并下载';
  const timeText = formatJobTime(updatedAt);
  const headHtml = restored
    ? `<div class="result-head"><span class="result-time">上次导出记录${timeText ? ` · ${escHtml(timeText)}` : ''}</span><button type="button" class="result-clear-btn" id="clear-job-btn">清除</button></div>`
    : '';

  resultDiv.innerHTML = `
    ${headHtml}
    <p>✓ 平台: ${escHtml(platformLabel || '题目导出')}</p>
    <p>✓ 题目数量: ${Number(totalCount) || 0}</p>
    ${ocrLine}
    <p>✓ ${doneText}</p>
  `;
  resultDiv.className = 'result';

  const clearBtn = document.getElementById('clear-job-btn');
  clearBtn?.addEventListener('click', () => {
    resultDiv.className = 'result hidden';
    setProgressBar(false);
    const statusDiv = document.getElementById('status');
    if (statusDiv) {
      statusDiv.textContent = '准备就绪 · 请选择下方对应平台导出';
      statusDiv.className = 'status';
    }
    persistLocalJobState({ state: 'idle' });
  });
}

function applyJobStateToUi(job, { restored = false } = {}) {
  if (!job || !job.state || job.state === 'idle') return;
  const statusDiv = document.getElementById('status');
  const resultDiv = document.getElementById('result');
  const buttons = Array.from(document.querySelectorAll('.platform-btn'));

  if (job.state === 'running') {
    const stale = job.updatedAt && (Date.now() - job.updatedAt > JOB_RUNNING_TTL_MS);
    if (stale) {
      setProgressBar(false);
      return;
    }
    const label = job.message ||
      (job.stage === 'ocr' && job.progress?.total
        ? `正在识别图片文字 ${job.progress.done}/${job.progress.total}...`
        : job.stage === 'docx'
          ? '图片识别完成，正在生成 Word 文档...'
          : '正在处理导出任务...');
    if (statusDiv) {
      statusDiv.textContent = label;
      statusDiv.className = 'status loading';
    }
    setProgressBar(true, job.percent ?? 20, label);
    buttons.forEach((btn) => { btn.disabled = true; });
    return;
  }

  buttons.forEach((btn) => { btn.disabled = false; });

  if (job.state === 'done') {
    setProgressBar(false);
    if (statusDiv) {
      statusDiv.textContent = job.message || `${job.platform || '题目'}成功导出 ${job.totalQuestions || 0} 道题目`;
      statusDiv.className = 'status success';
    }
    if (job.totalQuestions > 0) {
      renderCompletedResultCard(resultDiv, {
        platformLabel: job.platform || '题目导出',
        totalCount: job.totalQuestions,
        ocrStats: job.stats,
        exportFormat: job.format || 'docx',
        updatedAt: job.updatedAt,
        restored
      });
    }
    return;
  }

  if (job.state === 'error') {
    setProgressBar(false);
    if (statusDiv && job.error) {
      statusDiv.textContent = '错误: ' + job.error;
      statusDiv.className = 'status error';
    }
  }
}

function restoreSavedJobState() {
  if (!chrome?.storage?.local?.get) return;
  chrome.storage.local.get([JOB_STORAGE_KEY]).then((result) => {
    const job = result?.[JOB_STORAGE_KEY];
    if (job) {
      applyJobStateToUi(job, { restored: true });
    }
  }).catch(() => {
    // 静默忽略
  });
}

function listenBackgroundJobUpdates() {
  if (chrome?.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.action !== 'exportJobUpdate' || !message.job) return;
      applyJobStateToUi(message.job, { restored: false });
    });
  }

  if (chrome?.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes?.[JOB_STORAGE_KEY]?.newValue) return;
      applyJobStateToUi(changes[JOB_STORAGE_KEY].newValue, { restored: false });
    });
  }
}

function collectDataImages(data) {
  const images = [];
  const push = (list) => {
    for (const img of list || []) {
      if (img && (img.src || img.dataUrl)) images.push(img);
    }
  };
  for (const q of data?.questions || []) {
    push(q.titleImages);
    for (const o of q.options || []) push(o.images);
    for (const g of q.optionGroups || []) {
      for (const o of g.options || []) push(o.images);
    }
    push(q.myAnswerImages);
    push(q.answerImages);
    push(q.analysisImages);
  }
  return images;
}

async function inlineImagesFromTab(tabId, data) {
  const allImages = collectDataImages(data);
  const urls = Array.from(new Set(
    allImages
      .map((img) => img.src)
      .filter((src) => src && !src.startsWith('data:image/'))
  ));
  if (urls.length === 0 || !chrome?.scripting?.executeScript) return;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: async (targetUrls) => {
        const toBase64 = (bytes) => {
          const CHUNK = 8192;
          let binary = '';
          for (let i = 0; i < bytes.length; i += CHUNK) {
            binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
          }
          return btoa(binary);
        };
        const blobToDataUrl = async (blob) => {
          const mime = (blob.type || 'image/png').split(';')[0].trim().toLowerCase();
          if (/image\/(webp|svg\+xml)/i.test(mime) && typeof createImageBitmap === 'function') {
            try {
              const bmp = await createImageBitmap(blob);
              const canvas = document.createElement('canvas');
              canvas.width = bmp.width || 1;
              canvas.height = bmp.height || 1;
              const ctx = canvas.getContext('2d');
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(bmp, 0, 0);
              bmp.close?.();
              return { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
            } catch (e) {
              // fallback below
            }
          }
          const buf = await blob.arrayBuffer();
          return { dataUrl: `data:${mime.startsWith('image/') ? mime : 'image/png'};base64,${toBase64(new Uint8Array(buf))}` };
        };

        const out = {};
        const urlSet = new Set(targetUrls);
        // 1) 优先从页面已加载 <img> 中直接绘制（零额外网络请求，支持 blob: 与防盗链图）
        for (const img of Array.from(document.querySelectorAll('img'))) {
          const src = img.getAttribute('data-src') || img.getAttribute('data-original') || img.currentSrc || img.getAttribute('src') || '';
          let resolved = src;
          try { resolved = src.startsWith('blob:') || src.startsWith('data:') ? src : new URL(src, location.href).href; } catch (e) {}
          if (!urlSet.has(resolved) || out[resolved] || !img.complete || !img.naturalWidth) continue;
          try {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
            out[resolved] = { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
          } catch (e) {
            // 跨域画布污染，交由下方 fetch 或后台处理
          }
        }

        // 2) 对仍未转换的 URL（含 blob: 或同源带 Cookie 图）尝试在页面上下文 fetch
        for (const url of targetUrls) {
          if (out[url]) continue;
          try {
            const sameOrigin = url.startsWith('blob:') || new URL(url).origin === location.origin;
            if (!sameOrigin) continue;
            const resp = await fetch(url, { credentials: 'include' });
            if (!resp.ok) continue;
            const blob = await resp.blob();
            if (blob.type && !blob.type.startsWith('image/')) continue;
            out[url] = await blobToDataUrl(blob);
          } catch (e) {
            // 交由后台兜底
          }
        }
        return out;
      },
      args: [urls]
    });

    const merged = {};
    for (const item of results || []) {
      if (item?.result && typeof item.result === 'object') {
        Object.assign(merged, item.result);
      }
    }

    for (const img of allImages) {
      const info = img?.src ? merged[img.src] : null;
      if (info?.dataUrl) {
        img.dataUrl = info.dataUrl;
        if (!img.width && info.width) img.width = info.width;
        if (!img.height && info.height) img.height = info.height;
      }
    }
  } catch (error) {
    // 忽略预抓取异常，后续后台自动兜底下载
  }
}

async function finalizeAndExport(tabId, data, platformLabel, exportFormat, statusDiv, resultDiv) {
  const ocrConfig = getActiveOcrConfig();
  const allImages = collectDataImages(data);
  const hasBlobImages = allImages.some((img) => String(img.src || '').startsWith('blob:'));

  if (allImages.length > 0 && (hasBlobImages || ocrConfig.enabled)) {
    statusDiv.textContent = '正在准备题目图片...';
    statusDiv.className = 'status loading';
    setProgressBar(true, 28, `正在准备 ${allImages.length} 张题目图片...`);
    persistLocalJobState({
      state: 'running',
      platform: platformLabel,
      format: exportFormat,
      totalQuestions: data.totalCount,
      stage: 'images',
      percent: 28,
      message: `正在准备 ${allImages.length} 张题目图片...`
    });
    await inlineImagesFromTab(tabId, data);
  }

  if (ocrConfig.enabled && allImages.length > 0) {
    if (!ocrConfig.apiBaseUrl || !ocrConfig.model) {
      throw new Error('已启用图片转文字，请先在「配置」中填写视觉大模型 API 地址和模型名称');
    }
    await ensureApiOriginPermission(ocrConfig.apiBaseUrl);
  }

  const formatLabel = exportFormat === 'html'
    ? ' HTML 网页'
    : exportFormat === 'md'
      ? ' Markdown 文档'
      : ' Word 文档';

  const statusMsg = ocrConfig.enabled && allImages.length > 0
    ? `已抓取 ${data.totalCount} 题，正在调用视觉模型识别图片文字...`
    : `${platformLabel}成功抓取 ${data.totalCount} 道题目`;
  statusDiv.textContent = statusMsg;
  statusDiv.className = ocrConfig.enabled && allImages.length > 0 ? 'status loading' : 'status success';
  setProgressBar(
    true,
    ocrConfig.enabled && allImages.length > 0 ? 35 : 80,
    ocrConfig.enabled && allImages.length > 0 ? statusMsg : `正在生成${formatLabel}...`
  );
  persistLocalJobState({
    state: 'running',
    platform: platformLabel,
    format: exportFormat,
    totalQuestions: data.totalCount,
    stage: ocrConfig.enabled && allImages.length > 0 ? 'ocr' : 'export',
    percent: ocrConfig.enabled && allImages.length > 0 ? 35 : 80,
    message: statusMsg
  });

  resultDiv.innerHTML = `
    <p>✓ 平台: ${escHtml(platformLabel)}</p>
    <p>✓ 题目数量: ${data.totalCount}</p>
    <p>✓ 正在${ocrConfig.enabled && allImages.length > 0 ? '识别图片文字并' : ''}生成${formatLabel}...</p>
  `;
  resultDiv.className = 'result';

  let finalData = data;
  let ocrStats = null;

  if (exportFormat === 'html' || exportFormat === 'md') {
    if (ocrConfig.enabled && allImages.length > 0) {
      const ocrResp = await chrome.runtime.sendMessage({
        action: 'runVisionOcr',
        data,
        ocrConfig,
        platformLabel,
        format: exportFormat
      });
      if (!ocrResp?.success) {
        throw new Error(ocrResp?.error || '图片文字识别失败');
      }
      finalData = ocrResp.data;
      ocrStats = ocrResp.stats;
    }
    if (exportFormat === 'html') {
      downloadQuizHTML(finalData);
    } else {
      downloadQuizMarkdown(finalData);
    }
  } else {
    const docxResp = await generateAndDownload(finalData, ocrConfig);
    ocrStats = docxResp?.ocrStats || null;
  }

  const doneMsg = `${platformLabel}成功导出 ${finalData.totalCount} 道题目`;
  statusDiv.textContent = doneMsg;
  statusDiv.className = 'status success';
  setProgressBar(false);

  const now = Date.now();
  persistLocalJobState({
    state: 'done',
    platform: platformLabel,
    format: exportFormat,
    totalQuestions: finalData.totalCount,
    stage: 'done',
    percent: 100,
    message: doneMsg,
    stats: ocrStats,
    error: null
  });

  renderCompletedResultCard(resultDiv, {
    platformLabel,
    totalCount: finalData.totalCount,
    ocrStats,
    exportFormat,
    updatedAt: now,
    restored: false
  });
}

async function handlePlatformExtract(platform) {
  const statusDiv = document.getElementById('status');
  const resultDiv = document.getElementById('result');
  const buttons = Array.from(document.querySelectorAll('.platform-btn'));
  const config = platformConfigs[platform];
  const exportFormat = getSelectedExportFormat();

  try {
    buttons.forEach((button) => {
      button.disabled = true;
    });
    const startMsg = `正在抓取${config.name}题目...`;
    statusDiv.textContent = startMsg;
    statusDiv.className = 'status loading';
    resultDiv.className = 'result hidden';
    setProgressBar(true, 15, startMsg);
    persistLocalJobState({
      state: 'running',
      platform: config.name,
      format: exportFormat,
      totalQuestions: 0,
      stage: 'extract',
      percent: 15,
      message: startMsg,
      error: null
    });

    const tab = await resolveTargetTab();

    if (!tab?.id || !isSupportedPlatformPage(tab.url, platform)) {
      throw new Error(config.pageHint);
    }

    // 雨课堂 AI 学习空间作业页：从当前“作业”节点走 API 提取，避免误抓知识点目录
    if (platform === 'yuketang' && isYuketangLmsGraphExercisePage(tab.url)) {
      const yuketangMsg = '正在读取作业和逐题解析，请保持此窗口打开，暂勿手动切题…';
      statusDiv.textContent = yuketangMsg;
      setProgressBar(true, 20, yuketangMsg);
      persistLocalJobState({
        state: 'running',
        platform: '雨课堂（AI 学习空间作业）',
        format: exportFormat,
        stage: 'extract',
        percent: 20,
        message: yuketangMsg
      });
      const response = await extractYuketangLmsGraphExercise(tab.id, tab.url);
      if (!response.success) throw new Error(response.error);
      await finalizeAndExport(tab.id, response.data, '雨课堂（AI 学习空间作业）', exportFormat, statusDiv, resultDiv);
      return;
    }

    // 雨课堂 studentCards 页面：走 API 提取
    if (platform === 'yuketang' && isYuketangCardsPage(tab.url)) {
      const response = await extractYuketangCards(tab.id, tab.url);
      if (!response.success) throw new Error(response.error);
      await finalizeAndExport(tab.id, response.data, '雨课堂（习题集）', exportFormat, statusDiv, resultDiv);
      return;
    }

    const response = await extractQuestionsFromTab(tab.id, platform, tab.url);

    if (!response.success) {
      throw new Error(response.error);
    }

    await finalizeAndExport(tab.id, response.data, config.name, exportFormat, statusDiv, resultDiv);
  } catch (error) {
    statusDiv.textContent = '错误: ' + error.message;
    statusDiv.className = 'status error';
    resultDiv.className = 'result hidden';
    setProgressBar(false);
    persistLocalJobState({
      state: 'error',
      platform: config.name,
      format: exportFormat,
      message: error.message,
      error: error.message
    });
  } finally {
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
}

function getSelectedExportFormat() {
  return document.querySelector('input[name="export-format"]:checked')?.value || 'docx';
}

async function generateAndDownload(data, ocrConfig = null) {
  const payload = {
    action: 'generateDocx',
    data: data
  };
  if (ocrConfig?.enabled) {
    payload.ocrConfig = ocrConfig;
  }
  const response = await chrome.runtime.sendMessage(payload);

  if (!response?.success) {
    throw new Error(response?.error || '未收到导出结果，请重新打开扩展后重试');
  }
  return response;
}

async function extractQuestionsFromTab(tabId, platform, url) {
  if (platform === 'chaoxing') {
    const frameResponse = await extractQuestionsFromAllFrames(tabId);
    if (frameResponse && (frameResponse.success || frameResponse.fatal)) {
      return frameResponse;
    }
  }

  if (platform === 'yuketang' && !isYuketangExamResultPage(url)) {
    const aiExerciseResponse = await extractYuketangAiExerciseFromAllFrames(tabId);
    if (aiExerciseResponse?.recognized && !aiExerciseResponse.success) {
      return aiExerciseResponse;
    }
    if (aiExerciseResponse && aiExerciseResponse.success) {
      return aiExerciseResponse;
    }

    const frameResponse = await extractQuestionsFromAllFrames(tabId);
    if (frameResponse && (frameResponse.success || frameResponse.fatal)) {
      return frameResponse;
    }
  }

  try {
    return await requestQuestions(tabId);
  } catch (error) {
    if (!isMissingContentScriptError(error)) {
      throw error;
    }

    await injectContentScripts(tabId);
    return await requestQuestions(tabId);
  }
}

async function extractQuestionsFromAllFrames(tabId) {
  let results = await runExtractorInAllFrames(tabId);
  let failure = results.find((item) => item.result?.fatal)?.result;
  if (failure) return failure;
  let bestResponse = pickBestFrameResponse(results);

  if (bestResponse) {
    return bestResponse;
  }

  await injectContentScripts(tabId, true);
  results = await runExtractorInAllFrames(tabId);
  failure = results.find((item) => item.result?.fatal)?.result;
  if (failure) return failure;
  bestResponse = pickBestFrameResponse(results);
  return bestResponse || null;
}

async function runExtractorInAllFrames(tabId) {
  try {
    return await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: async () => {
        try {
        const waitForFontDecryptor = () => new Promise((resolve) => {
          if (!window.fontDecryptor || window.fontDecryptor.isReady()) {
            resolve(true);
            return;
          }
          const timer = setInterval(() => {
            if (!window.fontDecryptor || window.fontDecryptor.isReady()) {
              clearInterval(timer);
              clearTimeout(timeout);
              resolve(true);
            }
          }, 100);

          const timeout = setTimeout(() => {
            clearInterval(timer);
            resolve(false);
          }, 15000);
        });

        if (!window.QuestionExportParser) {
          return { success: false, error: 'parser not ready' };
        }

        const parser = new window.QuestionExportParser();
        const questionElements = parser.findQuestions();

        if (questionElements.length === 0) {
          return { success: false, error: parser.getNoQuestionMessage() };
        }

        if (!await waitForFontDecryptor()) {
          return { success: false, fatal: true, error: '字体仍在加载，请稍后重试导出' };
        }

        const questions = questionElements.map((element, index) => parser.parseQuestion(element, index));

        return {
          success: true,
          data: {
            title: parser.extractPageTitle(),
            platform: parser.platform,
            questions,
            totalCount: questions.length
          }
        };
        } catch (error) {
          return { success: false, fatal: true, error: error.message };
        }
      }
    });
  } catch (error) {
    return [];
  }
}

function pickBestFrameResponse(results) {
  return (results || [])
    .map((item) => item.result)
    .filter((result) => result && result.success && result.data && result.data.totalCount > 0)
    .sort((a, b) => b.data.totalCount - a.data.totalCount)[0] || null;
}

async function extractYuketangAiExerciseFromAllFrames(tabId) {
  let results = await runYuketangAiExerciseExtractorInAllFrames(tabId);
  let incomplete = results.find((item) => item.result?.recognized && !item.result.success)?.result;
  if (incomplete) return incomplete;
  let bestResponse = pickBestFrameResponse(results);

  if (bestResponse) {
    return bestResponse;
  }

  await injectContentScripts(tabId, true);
  results = await runYuketangAiExerciseExtractorInAllFrames(tabId);
  incomplete = results.find((item) => item.result?.recognized && !item.result.success)?.result;
  if (incomplete) return incomplete;
  bestResponse = pickBestFrameResponse(results);
  return bestResponse || null;
}

async function runYuketangAiExerciseExtractorInAllFrames(tabId, readHomeworkSections = false) {
  try {
    return await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: async (readHomeworkSections) => {
        try {
        const waitOnce = (ms = 1000) => new Promise((resolve) => setTimeout(resolve, ms));

        const isYuketangHost = location.hostname.includes('yuketang.cn');
        const getOrderButtons = () => Array.from(document.querySelectorAll([
          '.subject-item.J_order[data-order]',
          '.subject-item[data-order]',
          '[data-order].J_order',
          '[data-order][class*="subject"]'
        ].join(', '))).filter((button) => {
          return button instanceof HTMLElement && button.offsetParent !== null;
        });
        const orderButtons = getOrderButtons();
        const isIframeExercise = /\/v2\/web\/iframe-exercise\//.test(location.href);

        if (!isYuketangHost || (!isIframeExercise && orderButtons.length === 0)) {
          return { success: false, error: 'not yuketang ai exercise frame' };
        }

        if (readHomeworkSections) {
          if (!isIframeExercise || location.pathname.replace(/\/$/, '') !== readHomeworkSections.path) return null;
          const reviewed = document.querySelector('.subject-item > .item-body .subjective-remark, .subject-item .problem-remark');
          if (!reviewed) return null;
        }

        for (let attempt = 0; window.fontDecryptor && !window.fontDecryptor.isReady() && attempt < 150; attempt += 1) {
          await waitOnce(100);
        }
        if (window.fontDecryptor && !window.fontDecryptor.isReady()) {
          return { success: false, recognized: true, error: '字体仍在加载，请稍后重试导出' };
        }

        const cleanText = (text) => String(text || '')
          .replace(/\u00a0/g, ' ')
          .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
          .replace(/[ \t]*\n+[ \t]*/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        const decryptNodeText = (node) => {
          if (window.fontDecryptor && window.fontDecryptor.isReady()) {
            if (typeof window.fontDecryptor.decryptNodeText === 'function') {
              return window.fontDecryptor.decryptNodeText(node);
            }
          }

          if (!node) {
            return '';
          }

          if (node.nodeType === 3) {
            return window.fontDecryptor?.decrypt
              ? window.fontDecryptor.decrypt(node.nodeValue || '', node)
              : node.nodeValue || '';
          }

          if (node.nodeType !== 1) {
            return '';
          }

          return Array.from(node.childNodes || [])
            .map((child) => decryptNodeText(child))
            .join('');
        };

        const isVisible = (node) => {
          if (!(node instanceof HTMLElement)) {
            return false;
          }

          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            Number(style.opacity) !== 0 &&
            rect.width > 0 &&
            rect.height > 0;
        };

        const noiseSelectors = [
          'script',
          'style',
          'noscript',
          'template',
          '.subject-item.J_order',
          '.subject-item[data-order]',
          '[data-order].J_order',
          '[data-order][class*="subject"]',
          '[class*="pagination"]',
          '[class*="nav"]',
          '[class*="menu"]',
          '[class*="toolbar"]'
        ];

        const removeNoise = (root) => {
          noiseSelectors.forEach((selector) => {
            root.querySelectorAll(selector).forEach((child) => child.remove());
          });
        };

        const readVisibleText = (node) => {
          if (!node) {
            return '';
          }

          const clone = window.fontDecryptor?.cloneForExtraction?.(node) || node.cloneNode(true);
          removeNoise(clone);

          return cleanText(decryptNodeText(clone) || clone.innerText || clone.textContent || '');
        };

        const imageSource = (image) => {
          const source = image.getAttribute('data-src') || image.getAttribute('data-original') ||
            image.getAttribute('_src') || image.currentSrc || image.getAttribute('src');
          if (!source) return '';
          try { return new URL(source, location.href).href; } catch (error) { return ''; }
        };

        const extractImages = (node) => {
          if (!node) return [];
          const seen = new Set();
          return (node.matches('img') ? [node] : Array.from(node.querySelectorAll('img'))).map((image) => ({
            src: imageSource(image),
            alt: image.getAttribute('alt') || '题目图片',
            width: Number(image.naturalWidth || image.getAttribute('width')) || undefined,
            height: Number(image.naturalHeight || image.getAttribute('height')) || undefined
          })).filter((image) => {
            if (!image.src || seen.has(image.src)) return false;
            seen.add(image.src);
            return true;
          });
        };

        const sectionImages = (panel, section) => {
          const selectors = {
            mine: '.my-answer, .myAnswer, .user-answer',
            answer: '.correct-answer, .right-answer, .standard-answer, .reference-answer, .correctAnswer',
            analysis: '.analysis, .answer-analysis, .question-analysis, [class*="analysis"]'
          };
          return Array.from(panel.querySelectorAll('img')).filter((image) => {
            let node = image.parentElement;
            while (node && node !== panel) {
              const owner = Object.keys(selectors).find((key) => node.matches(selectors[key]));
              if (owner) return owner === section;
              const labels = new Set(Array.from(readVisibleText(node).matchAll(/我的答案|正确答案|参考答案|标准答案|答案解析|试题解析|解析/g),
                (match) => match[0] === '我的答案' ? 'mine' : /解析/.test(match[0]) ? 'analysis' : 'answer'));
              if (labels.size === 1) return labels.has(section);
              node = node.parentElement;
            }
            return false;
          }).flatMap(extractImages);
        };

        const sanitizeRichHtml = (node) => {
          if (!node) {
            return '';
          }

          const clone = window.fontDecryptor?.cloneForExtraction?.(node) || node.cloneNode(true);
          removeNoise(clone);
          const decode = (current) => {
            if (current.nodeType === 3) {
              current.nodeValue = decryptNodeText(current);
              return;
            }
            Array.from(current.childNodes || []).forEach(decode);
            current.classList?.remove('xuetangx-com-encrypted-font', 'exam-font', 'font-cxsecret', 'cxsecret');
          };
          decode(clone);
          clone.querySelectorAll('img').forEach((image) => {
            const source = imageSource(image);
            if (source) image.setAttribute('src', source);
          });
          clone.querySelectorAll('*').forEach((element) => {
            Array.from(element.attributes || []).forEach((attr) => {
              const name = attr.name.toLowerCase();
              if (name.startsWith('on') || name === 'style') {
                element.removeAttribute(attr.name);
                return;
              }

              if (!['class', 'src', 'alt', 'title', 'href'].includes(name)) {
                element.removeAttribute(attr.name);
                return;
              }

              if (name === 'src') {
                try {
                  element.setAttribute('src', new URL(attr.value, location.href).href);
                } catch (error) {
                  element.removeAttribute('src');
                }
              }

              if (name === 'href' && /^javascript:/i.test(attr.value || '')) {
                element.removeAttribute('href');
              }
            });
          });

          return clone.innerHTML || clone.textContent || '';
        };

        const findYuketangFontUrl = () => {
          const defaultFontUrl = 'https://fe-static-yuketang.yuketang.cn/fe_font/product/exam_font_239fdcc493de4ef5a4d14835f3a0243c.ttf';
          const resourceUrl = (performance.getEntriesByType('resource') || [])
            .map((entry) => entry.name)
            .find((url) => /exam_font_[\w-]+\.ttf/i.test(url));
          if (resourceUrl) {
            return resourceUrl;
          }

          const styleText = Array.from(document.querySelectorAll('style'))
            .map((style) => style.textContent || '')
            .join('\n');
          const match = styleText.match(/https?:\/\/[^"')\s]+exam_font_[^"')\s]+\.ttf/i);
          return match ? match[0] : defaultFontUrl;
        };

        const visibleElements = (selector, scope = document) => {
          return Array.from(scope.querySelectorAll(selector)).filter(isVisible);
        };

        const scoreQuestionPanel = (node) => {
          const text = readVisibleText(node);
          if (!text || text.length < 4) {
            return -Infinity;
          }

          let score = Math.min(text.length, 1200) / 100;
          if (/(正确答案|参考答案|标准答案|我的答案|答案解析|解析)/.test(text)) score += 8;
          if (/(单选题|多选题|判断题|填空题|简答题|主观题)/.test(text)) score += 4;
          if (/(^|\s)[A-H][\.\s、:：\)]\s*\S+/.test(text)) score += 5;
          if (node.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')) score += 4;
          if (node.matches('.subject-item, [data-order], [class*="nav"], [class*="menu"]')) score -= 20;
          if (visibleElements('.subject-item.J_order[data-order], .subject-item[data-order], [data-order].J_order', node).length > 3) score -= 15;
          return score;
        };

        const findQuestionPanel = () => {
          if (readHomeworkSections) {
            return visibleElements('.subject-item > .item-body')[0]?.parentElement || null;
          }

          const selectors = [
            '.question-main',
            '.question-content',
            '.question-detail',
            '.subject-detail',
            '.subject-content',
            '.exercise-subject',
            '.exercise-content',
            '.problem-detail',
            '.problem-content',
            '.container-problem',
            '.a4-paper-problem',
            '[data-question-id]',
            '[data-problem-id]',
            '[class*="question-main"]',
            '[class*="question-content"]',
            '[class*="questionDetail"]',
            '[class*="subject-detail"]',
            '[class*="subjectContent"]',
            '[class*="problem-detail"]',
            '[class*="problemContent"]'
          ];
          const candidates = selectors.flatMap((selector) => visibleElements(selector));
          const unique = Array.from(new Set(candidates.length > 0 ? candidates : visibleElements('main, section, article, .content, .main, body')));
          return unique
            .map((node) => ({ node, score: scoreQuestionPanel(node) }))
            .sort((a, b) => b.score - a.score)[0]?.node || null;
        };

        const stripQuestionNoise = (text) => cleanText(text)
          .replace(/^\d+[\.\s、:：)]*\s*/, '')
          .replace(/^[\(\[【]?(单选题|多选题|判断题|填空题|简答题|主观题|问答题|论述题|名词解释)[\)\]】]?\s*/i, '')
          .replace(/\s*(正确答案|参考答案|标准答案|我的答案|答案解析|解析|收起解析).*$/i, '')
          .trim();

        const parseOptionText = (text, index) => {
          const normalized = cleanText(text)
            .replace(/\s*(正确答案|参考答案|标准答案|我的答案|答案解析|解析).*$/i, '')
            .trim();
          const match = normalized.match(/^([A-H])[\.\s、:：\)]\s*(.*)$/i);
          if (match) {
            return { label: match[1].toUpperCase(), text: cleanText(match[2]) };
          }

          return { label: String.fromCharCode(65 + index), text: normalized };
        };

        const extractOptions = (panel) => {
          const selectors = [
            '.option-item',
            '.answer-option',
            '.question-option',
            '.choice-item',
            '.el-radio',
            '.el-checkbox',
            '[role="radio"]',
            '[role="checkbox"]',
            'label',
            'li'
          ].join(', ');
          const nodes = visibleElements(selectors, panel)
            .filter((node) => {
              const text = readVisibleText(node);
              return /^([A-H])[\.\s、:：\)]\s*\S+/i.test(text) ||
                (/^[A-H][.、:：)]/i.test(text) && node.querySelector('img')) ||
                node.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
            })
            .filter((node) => {
              const childOptionCount = Array.from(node.children || [])
                .filter((child) => /^([A-H])[\.\s、:：\)]\s*\S+/i.test(readVisibleText(child)))
                .length;
              return childOptionCount <= 1;
            });

          const seen = new Set();
          const fromNodes = nodes.map((node, index) => {
            const option = parseOptionText(readVisibleText(node), index);
            return {
              ...option,
              html: sanitizeRichHtml(node),
              images: extractImages(node),
              isChecked: Boolean(node.matches('.checked, .selected, .active, [aria-checked="true"]') ||
                node.querySelector('input:checked, .checked, .selected, .active, [aria-checked="true"]')),
              isCorrect: Boolean(node.matches('.right, .correct') || node.querySelector('.right, .correct'))
            };
          }).filter((option) => {
            const key = `${option.label}:${option.text}`;
            if ((!option.text && option.images.length === 0) || seen.has(key) || /^(正确答案|参考答案|标准答案|我的答案|答案解析|解析)/.test(option.text)) {
              return false;
            }

            seen.add(key);
            return true;
          }).slice(0, 8);

          if (fromNodes.length >= 2) {
            return fromNodes;
          }

          const text = readVisibleText(panel)
            .replace(/\s*(正确答案|参考答案|标准答案|我的答案|答案解析|解析).*$/i, '');
          const matches = Array.from(text.matchAll(/(?:^|\s)([A-H])[\.\s、:：\)]\s*(.*?)(?=\s+[A-H][\.\s、:：\)]\s*|$)/gi));
          return matches.map((match, index) => ({
            label: match[1].toUpperCase(),
            text: cleanText(match[2]),
            html: '',
            isChecked: false
          })).filter((option) => option.text && option.text.length <= 300).slice(0, 8);
        };

        const extractLabeledText = (panel, labelPattern, stopPattern) => {
          const text = readVisibleText(panel);
          const match = text.match(new RegExp(`(?:${labelPattern})[:：]?\\s*(.+?)(?=\\s*(?:${stopPattern})|$)`, 'i'));
          return match ? cleanText(match[1]) : null;
        };

        const extractAnswer = (panel, options) => {
          const answer = extractLabeledText(
            panel,
            '正确答案|参考答案|标准答案|(?<!我的|正确|参考|标准)答案',
            '我的答案|答案解析|解析|收起解析|AI讲解|知识点|本题得分|得分'
          );
          if (!answer) {
            const checked = options.filter((option) => option.isCorrect);
            return checked.length > 0 ? checked.map((option) => `${option.label}. ${option.text}`).join('、') : null;
          }

          const compact = answer.replace(/[，,、\s]+/g, '').toUpperCase();
          if (/^[A-H]+$/.test(compact)) {
            const matchedOptions = compact
              .split('')
              .map((label) => options.find((option) => option.label === label))
              .filter(Boolean);
            return matchedOptions.length > 0
              ? matchedOptions.map((option) => `${option.label}. ${option.text}`).join('、')
              : compact.split('').join('、');
          }

          return answer;
        };

        const extractAnalysis = (panel) => {
          return extractLabeledText(
            panel,
            '答案解析|解析|试题解析',
            '正确答案|参考答案|标准答案|我的答案|收起解析|AI讲解|知识点|本题得分|得分'
          );
        };

        const findTitleNode = (panel) => {
          const titleSelectors = [
            '.question-title',
            '.subject-title',
            '.problem-title',
            '.question-stem',
            '.subject-stem',
            '.problem-stem',
            '[class*="question-title"]',
            '[class*="subject-title"]',
            '[class*="problem-title"]',
            '[class*="questionStem"]',
            '[class*="subjectStem"]',
            '[class*="problemStem"]'
          ];
          for (const selector of titleSelectors) {
            const node = visibleElements(selector, panel)[0];
            if (node && (stripQuestionNoise(readVisibleText(node)).length >= 2 || node.querySelector('img'))) {
              return node;
            }
          }

          return null;
        };

        const extractTitle = (panel) => {
          const titleNode = findTitleNode(panel);
          if (titleNode) {
            return stripQuestionNoise(readVisibleText(titleNode));
          }

          const cloneText = readVisibleText(panel);
          const optionIndex = cloneText.search(/\s+[A-H][\.\s、:：\)]\s*\S+/);
          const answerIndex = cloneText.search(/\s*(正确答案|参考答案|标准答案|我的答案|答案解析|解析)/);
          const endCandidates = [optionIndex, answerIndex].filter((index) => index > 0);
          const end = endCandidates.length > 0 ? Math.min(...endCandidates) : cloneText.length;
          return stripQuestionNoise(cloneText.slice(0, end)) || '未找到题目';
        };

        const inferType = (title, options, answer) => {
          const joined = `${title} ${answer || ''}`;
          if (/多选题|多选/.test(joined) || options.filter((option) => option.isChecked).length > 1) return '多选题';
          if (/判断题|判断/.test(joined) || (options.length === 2 && options.every((option) => /^(对|错|正确|错误)$/.test(option.text)))) return '判断题';
          if (/填空题|填空/.test(joined)) return '填空题';
          if (/简答题|主观题|问答题|论述题|名词解释/.test(joined)) return '简答题';
          return options.length > 0 ? '单选题' : '未知题型';
        };

        const homeworkNumber = (panel) =>
          Number(panel?.querySelector('.item-type')?.textContent.match(/^\s*(\d+)\s*[.．、]/)?.[1]);

        const readChoiceReview = (panel, remark, fields) => {
          const labels = Array.from(panel.querySelectorAll('.item-body label.el-radio, .item-body label.el-checkbox'));
          if (!labels.length) return;
          const judgment = panel.querySelector('.item-type').textContent.includes('判断题');
          const displayValue = (value) => {
            if (judgment && /^(true|1|正确|对)$/i.test(value)) return '正确';
            if (judgment && /^(false|0|错误|错)$/i.test(value)) return '错误';
            return value;
          };
          const selected = labels.filter((label) =>
            label.matches('.is-checked, [aria-checked="true"]') || label.querySelector('input')?.checked
          ).map((label) => displayValue(cleanText(label.querySelector('input')?.value ||
            label.querySelector('.radioInput, .checkboxInput')?.textContent))).filter(Boolean);
          if (selected.length) {
            fields.myAnswer = selected.join('、');
            fields.myAnswerHtml = '';
            fields.myAnswerImages = [];
            fields.showMyAnswer = true;
          }
          const answerLine = Array.from(remark.children).map((child) => cleanText(child.textContent))
            .find((text) => /^正确答案\s*[:：]/.test(text));
          const value = answerLine?.replace(/^正确答案\s*[:：]\s*/, '').split(/[(（]/)[0].trim();
          if (!value) return;
          const answer = judgment ? displayValue(value) : value.replace(/[、,，\s]/g, '').split('').join('、');
          if (judgment ? !/^(正确|错误)$/.test(answer) : !/^[A-Z](、[A-Z])*$/.test(answer)) return;
          Object.assign(fields, { answer, correctAnswer: answer, answerHtml: '', answerImages: [] });
        };

        const expandReview = async (panel, order) => {
          const toggle = panel.querySelector('.problem-remark--more');
          if (!toggle || !isVisible(toggle) || cleanText(toggle.textContent) !== '查看解析') return;
          toggle.click();
          for (let attempt = 0; attempt < 60; attempt++) {
            await waitOnce(50);
            const current = findQuestionPanel();
            if (homeworkNumber(current) !== order) break;
            const content = current.querySelector('.problem-remark--content');
            if (content && (cleanText(content.textContent) || content.querySelector('img'))) return;
          }
          throw new Error(`第 ${order} 题解析未加载完成，请刷新作业后重试`);
        };

        const readFillBlankReview = (panel, remark, fields) => {
          const typeText = cleanText(panel.querySelector('.item-type')?.textContent || '');
          const blankInputs = Array.from(panel.querySelectorAll('.item-body input[type="text"], .item-body textarea, .item-body .blank-item, .item-body .fill-blank-item, .item-body .blank-input'));
          if (!/填空/.test(typeText) && blankInputs.length === 0) return;

          const formatBlanks = (items) => {
            const cleaned = items.map((s) => cleanText(s)).filter(Boolean);
            if (cleaned.length === 0) return '';
            if (cleaned.length === 1) return cleaned[0];
            const numbered = cleaned.every((s) => /^(?:[(（]\d+[)）]|第\s*\d+\s*空|\d+[.．、:：])/.test(s));
            return numbered ? cleaned.join(' ') : cleaned.map((s, idx) => `(${idx + 1}) ${s}`).join(' ');
          };

          const myParts = blankInputs
            .map((node) => {
              if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
                return node.value || node.getAttribute('value') || '';
              }
              return readVisibleText(node);
            })
            .filter(Boolean);
          if (myParts.length > 0 && !fields.myAnswer) {
            fields.myAnswer = formatBlanks(myParts);
            fields.myAnswerHtml = '';
            fields.showMyAnswer = true;
          }

          if (remark) {
            const answerNodes = Array.from(remark.querySelectorAll('.blank-answer, .fill-blank-answer, .answer-item, li, p, div'))
              .filter((child) => {
                const text = cleanText(readVisibleText(child));
                return /^(?:正确答案|参考答案|标准答案)\s*[:：]/.test(text) &&
                  !Array.from(child.children || []).some((sub) => /^(?:正确答案|参考答案|标准答案)\s*[:：]/.test(cleanText(readVisibleText(sub))));
              });
            const answerNode = answerNodes[0];
            if (answerNode) {
              const rawAns = readVisibleText(answerNode).replace(/^(?:正确答案|参考答案|标准答案)\s*[:：]\s*/, '').trim();
              const ansImages = extractImages(answerNode);
              if (rawAns || ansImages.length > 0) {
                fields.answer = rawAns;
                fields.correctAnswer = rawAns;
                fields.answerHtml = sanitizeRichHtml(answerNode);
                fields.answerImages = ansImages;
              }
            }
          }
        };

        const parseCurrentQuestion = (fallbackNumber) => {
          const panel = findQuestionPanel();
          if (!panel) {
            return null;
          }

          if (readHomeworkSections) {
            const number = homeworkNumber(panel);
            if (number !== fallbackNumber) return null;

            const fields = { number };
            const remark = panel.querySelector('.problem-remark');
            if (remark) readChoiceReview(panel, remark, fields);
            readFillBlankReview(panel, remark, fields);
            const mine = panel.querySelector('.my-answer-content');
            if (mine) {
              fields.myAnswer = readVisibleText(mine);
              fields.myAnswerHtml = sanitizeRichHtml(mine);
              fields.myAnswerImages = extractImages(mine);
            }
            const explanation = panel.querySelector('.problem-explain__analysis');
            const analysis = explanation?.querySelector('.problem-explain__analysis-content') ||
              remark?.querySelector('.problem-remark--content');
            const toggle = explanation?.querySelector('.problem-explain__toggle');
            if (analysis && (isVisible(analysis) || isVisible(toggle) || isVisible(remark?.querySelector('.problem-remark--more')))) {
              fields.analysis = readVisibleText(analysis);
              fields.analysisHtml = sanitizeRichHtml(analysis);
              fields.analysisImages = extractImages(analysis);
            }
            if (panel.querySelector('.problem-open-remark')?.textContent.includes('未批改')) {
              fields.score = null;
            }
            return fields;
          }

          const title = extractTitle(panel);
          const titleNode = findTitleNode(panel);
          const titleImages = extractImages(titleNode);
          const options = extractOptions(panel);
          const answer = extractAnswer(panel, options);
          const analysis = extractAnalysis(panel);
          const inputValues = Array.from(panel.querySelectorAll('input[type="text"], textarea'))
            .map((el) => cleanText(el.value || el.getAttribute('value') || ''))
            .filter(Boolean);
          const formattedInputAnswer = inputValues.length > 1
            ? inputValues.map((val, idx) => `(${idx + 1}) ${val}`).join(' ')
            : (inputValues[0] || null);
          const myAnswer = extractLabeledText(panel, '我的答案', '正确答案|参考答案|标准答案|答案解析|解析|本题得分|得分') ||
            options.filter((option) => option.isChecked).map((option) => `${option.label}. ${option.text}`).join('、') ||
            formattedInputAnswer || null;
          const type = inferType(title, options, answer);

          if (!title && titleImages.length === 0 && options.length === 0 && !answer) {
            return null;
          }

          return {
            number: fallbackNumber,
            title,
            titleHtml: titleNode ? sanitizeRichHtml(titleNode) : '',
            titleImages,
            options,
            myAnswer,
            myAnswerImages: sectionImages(panel, 'mine'),
            correctAnswer: answer,
            answer,
            answerImages: sectionImages(panel, 'answer'),
            analysis,
            analysisImages: sectionImages(panel, 'analysis'),
            score: null,
            type
          };
        };

        const seenOrders = new Set();
        const sortedButtons = orderButtons
          .map((button, index) => ({
            button,
            order: Number(button.dataset.order || button.textContent || index + 1) || index + 1
          }))
          .sort((a, b) => a.order - b.order)
          .filter(({ order }) => {
            if (seenOrders.has(order)) return false;
            seenOrders.add(order);
            return true;
          });
        if (readHomeworkSections && (sortedButtons.length !== readHomeworkSections.count ||
            sortedButtons.some(({ order }, index) => order !== index + 1))) {
          return { success: false, recognized: true, error: '答题卡题号与作业题数不一致，请等待作业完整加载后重试' };
        }
        const questions = [];
        const panelSnapshot = () => {
          const panel = findQuestionPanel();
          if (!panel) return '';
          return `${panel.dataset.questionId || panel.dataset.problemId || ''}::${panel.innerHTML}`;
        };
        const waitForQuestion = async (order, previousSnapshot, alreadySelected) => {
          let lastSnapshot = '';
          let stableCount = 0;
          const interval = readHomeworkSections ? 60 : 250;
          for (let attempt = 0; attempt < 15000 / interval; attempt += 1) {
            await waitOnce(interval);
            const snapshot = panelSnapshot();
            const loading = visibleElements('[aria-busy="true"], .el-loading-mask, .loading-mask').length > 0;
            if (!loading && snapshot && (alreadySelected || snapshot !== previousSnapshot)) {
              stableCount = snapshot === lastSnapshot ? stableCount + 1 : 1;
              if (stableCount >= 3) {
                if (readHomeworkSections) {
                  const panel = findQuestionPanel();
                  if (homeworkNumber(panel) !== order ||
                      !panel.querySelector('.subjective-remark, .problem-remark, .my-answer-content')) continue;
                  await expandReview(panel, order);
                }
                const question = parseCurrentQuestion(order);
                if (question) return question;
              }
            } else {
              stableCount = 0;
            }
            lastSnapshot = snapshot;
          }
          return null;
        };

        const selectedButton = '.active, .selected, .current, .on, [aria-current="true"], [aria-selected="true"]';
        const initial = sortedButtons.find(({ button }) => button.matches(selectedButton));
        const initiallyOpen = readHomeworkSections && Boolean(findQuestionPanel()?.querySelector('.problem-remark--content'));
        const currentButton = ({ button, order }) => button.isConnected ? button :
          getOrderButtons().find((item) => Number(item.dataset.order) === order);
        try {
          if (sortedButtons.length === 0) {
            const question = parseCurrentQuestion(1);
            if (question) {
              questions.push(question);
            }
          } else {
            for (const item of sortedButtons) {
              const { order } = item;
              const button = currentButton(item);
              if (!button) throw new Error(`找不到第 ${order} 题，请刷新作业后重试`);
              const previousSnapshot = panelSnapshot();
              const alreadySelected = button.matches(selectedButton);
              if (!alreadySelected) button.click();
              const question = await waitForQuestion(order, previousSnapshot, alreadySelected);
              if (!question) {
                return { success: false, recognized: true, error: `第 ${order} 题未完成切换或加载，无法确认题目完整，请加载页面后重试` };
              }
              questions.push(question);
            }
          }
        } finally {
          if (readHomeworkSections && initial) {
            const button = currentButton(initial);
            if (button && !button.matches(selectedButton)) {
              button.click();
              for (let i = 0; i < 50 && homeworkNumber(findQuestionPanel()) !== initial.order; i++) await waitOnce(50);
            }
            const panel = findQuestionPanel();
            if (homeworkNumber(panel) === initial.order) {
              const toggle = panel.querySelector('.problem-remark--more');
              const action = initiallyOpen ? '查看解析' : '收起解析';
              if (toggle && cleanText(toggle.textContent) === action) toggle.click();
            }
          }
        }

        const uniqueQuestions = questions;

        if (uniqueQuestions.length === 0) {
          return { success: false, recognized: true, error: '未找到雨课堂 AI 学习空间测试题' };
        }

        return {
          success: true,
          data: {
            title: cleanText(document.title || '长江雨课堂 AI 学习空间测试题') || '长江雨课堂 AI 学习空间测试题',
            platform: 'yuketang',
            yuketangFontUrl: findYuketangFontUrl(),
            questions: uniqueQuestions,
            totalCount: uniqueQuestions.length
          }
        };
        } catch (error) {
          return { success: false, recognized: true, fatal: true, error: error.message };
        }
      },
      args: [readHomeworkSections]
    });
  } catch (error) {
    return [];
  }
}

async function requestQuestions(tabId) {
  return await chrome.tabs.sendMessage(tabId, {
    action: 'extractQuestions'
  });
}

function isMissingContentScriptError(error) {
  return /Receiving end does not exist|Could not establish connection/i.test(error.message || '');
}

async function injectContentScripts(tabId, allFrames = false) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames },
    files: [
      'lib/typr.js',
      'lib/font-decrypt.js',
      'content/parser.js',
      'content/content.js'
    ]
  });
}

function isSupportedPlatformPage(url, platform) {
  if (!url || !platformConfigs[platform]) {
    return false;
  }

  try {
    const { hostname, origin, pathname } = new URL(url);
    if (platform === 'icve') {
      return origin === 'https://zjy2.icve.com.cn' && /^\/study\/spocviewsJob\/?$/i.test(pathname);
    }
    if (platform === 'yuketang' && isYuketangExamResultPage(url)) {
      return true;
    }
    return platformConfigs[platform].hosts.some((host) => isHostMatch(hostname, host));
  } catch (error) {
    return false;
  }
}

function isYuketangExamResultPage(url) {
  if (!url) return false;
  const { origin, pathname } = new URL(url);
  return origin === 'https://examination.xuetangx.com' && /^\/result\/\d+\/?$/.test(pathname);
}

function isHostMatch(hostname, allowedHost) {
  return hostname === allowedHost || hostname.endsWith(`.${allowedHost}`);
}

// ── 雨课堂 studentCards 习题集支持 ────────────────────────────────

function isYuketangCardsPage(url) {
  return url && url.includes('yuketang.cn') && url.includes('/studentCards/');
}

function isYuketangLmsGraphExercisePage(url) {
  return Boolean(url && url.includes('yuketang.cn') && /\/ai-workspace\/lms-graph\/\d+\/exercise\/\d+/.test(url));
}

async function extractYuketangLmsGraphExercise(tabId, url) {
  const parsedUrl = new URL(url);
  const match = parsedUrl.pathname.match(/\/ai-workspace\/lms-graph\/(\d+)\/exercise\/(\d+)/);
  const classroomId = match?.[1] || '';
  const exerciseId = match?.[2] || '';

  if (!classroomId || !exerciseId) {
    return { success: false, error: '无法从当前作业 URL 解析课堂 ID 或作业 ID' };
  }

  const [{ result: decryptorReady } = {}] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => Boolean(window.fontDecryptor && typeof window.fontDecryptor._buildDynamicMapping === 'function')
  });

  if (!decryptorReady) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [
        'lib/typr.js',
        'lib/font-decrypt.js'
      ]
    });
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (classroomId, exerciseId) => {
      const cleanText = (text) => String(text ?? '')
        .replace(/\u00a0/g, ' ')
        .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
        .replace(/[ \t]*\n+[ \t]*/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const waitForFontDecryptor = async () => {
        const decryptor = window.fontDecryptor;
        if (!decryptor) {
          return null;
        }

        for (let i = 0; i < 150; i += 1) {
          if (decryptor.isReady && decryptor.isReady()) {
            return decryptor;
          }

          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        throw new Error('字体仍在加载，请稍后重试导出');
      };

      const decryptor = await waitForFontDecryptor();
      let exerciseDecryptMap = null;
      const decryptText = (text) => {
        if (!text || /^[\x00-\x7F]*$/.test(text)) return String(text || '');
        if (!exerciseDecryptMap || exerciseDecryptMap.size === 0) {
          throw new Error('当前作业的加密字体未能可靠识别，请刷新页面后重试导出');
        }
        return Array.from(String(text || ''), (char) => {
          if (exerciseDecryptMap.unresolvedCharacters?.has(char)) {
            throw new Error('当前作业的加密字体包含未识别字符，请刷新页面后重试导出');
          }
          return exerciseDecryptMap.get(char) ?? char;
        }).join('');
      };

      const decryptEncryptedNodes = (root) => {
        const selector = [
          '.xuetangx-com-encrypted-font',
          '[style*="exam-data-decrypt-font"]',
          '[style*="exam-font"]'
        ].join(', ');
        const visit = (node, encrypted = false) => {
          if (node.nodeType === 3) {
            if (encrypted) node.nodeValue = decryptText(node.nodeValue || '');
            return;
          }
          if (node.nodeType !== 1) return;
          const family = node.style?.fontFamily?.split(',')[0]?.replace(/['"]/g, '').trim();
          const isEncrypted = family
            ? /^(exam-data-decrypt-font|exam-font)$/i.test(family)
            : encrypted || node.matches(selector);
          Array.from(node.childNodes).forEach((child) => visit(child, isEncrypted));
          if (isEncrypted) {
            node.classList.remove('xuetangx-com-encrypted-font');
            node.style.removeProperty('font-family');
          }
        };
        visit(root);
      };

      const normalizeImageSrc = (root) => {
        root.querySelectorAll('img').forEach((img) => {
          const src = img.getAttribute('src');
          if (!src) {
            return;
          }

          try {
            img.setAttribute('src', new URL(src, location.href).href);
          } catch (error) {
            img.removeAttribute('src');
          }
        });
      };

      const sanitizeRichHtml = (html) => {
        const div = document.createElement('div');
        div.innerHTML = html || '';
        div.querySelectorAll('script, style, noscript, template').forEach((node) => node.remove());
        decryptEncryptedNodes(div);
        div.querySelectorAll('*').forEach((element) => {
          Array.from(element.attributes || []).forEach((attr) => {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || name === 'style') {
              element.removeAttribute(attr.name);
              return;
            }

            if (!['class', 'src', 'alt', 'title', 'href'].includes(name)) {
              element.removeAttribute(attr.name);
              return;
            }

            if (name === 'href' && /^javascript:/i.test(attr.value || '')) {
              element.removeAttribute('href');
            }
          });
        });
        normalizeImageSrc(div);
        return div.innerHTML || '';
      };

      const htmlToText = (html) => {
        const div = document.createElement('div');
        div.innerHTML = html || '';
        decryptEncryptedNodes(div);
        return cleanText(div.innerText || div.textContent || '');
      };

      const extractImages = (html) => {
        const div = document.createElement('div');
        div.innerHTML = html || '';
        normalizeImageSrc(div);
        return Array.from(div.querySelectorAll('img'))
          .map((img) => ({
            src: img.getAttribute('src') || '',
            alt: img.getAttribute('alt') || '题目图片',
            width: Number(img.naturalWidth || img.width || 0) || undefined,
            height: Number(img.naturalHeight || img.height || 0) || undefined
          }))
          .filter((image) => image.src);
      };

      const requestOptions = {
        credentials: 'include',
        headers: {
          xtbz: 'ykt',
          'xt-agent': 'web'
        }
      };

      try {
        const pageOrigin = location.origin;
        const leafResponse = await fetch(
          `${pageOrigin}/mooc-api/v1/lms/learn/leaf_info/${classroomId}/${exerciseId}/?classroom_id=${classroomId}`,
          requestOptions
        );
        if (!leafResponse.ok) {
          throw new Error(`leaf_info API ${leafResponse.status}`);
        }

        const leafJson = await leafResponse.json();
        const leafData = leafJson.data || {};
        const exerciseListId =
          leafData.content_info?.leaf_type_id ||
          leafData.leaf_type_id ||
          exerciseId;
        const title = cleanText(leafData.name || document.title || `作业_${exerciseId}`);

        const exerciseResponse = await fetch(
          `${pageOrigin}/mooc-api/v1/lms/exercise/get_exercise_list/${exerciseListId}/?classroom_id=${classroomId}`,
          requestOptions
        );
        if (!exerciseResponse.ok) {
          throw new Error(`get_exercise_list API ${exerciseResponse.status}`);
        }

        const exerciseJson = await exerciseResponse.json();
        const exerciseData = exerciseJson.data || {};
        const problems = Array.isArray(exerciseData.problems) ? exerciseData.problems : [];
        const exerciseFontUrl = exerciseData.font
          ? new URL(exerciseData.font, location.origin).href
          : '';

        if (decryptor && exerciseFontUrl && typeof decryptor._buildDynamicMapping === 'function') {
          try {
            const map = await decryptor._buildDynamicMapping({
              label: `exercise API (${exerciseFontUrl.split('/').pop()})`,
              base64: null,
              url: exerciseFontUrl,
              fontFamily: 'exam-data-decrypt-font'
            });

            if (map && map.size > 0) {
              exerciseDecryptMap = map;
            }
          } catch (error) {
            console.warn('雨课堂作业字体动态解密失败:', error);
          }
        }

        const resolveMediaUrl = (raw) => {
          const value = String(raw || '').trim();
          if (!value) return '';
          if (value.startsWith('data:image/')) return value;
          try { return new URL(value, location.href).href; } catch (error) { return ''; }
        };

        const dedupeImageList = (images) => {
          const seen = new Set();
          return (images || []).filter((img) => {
            if (!img || !img.src || seen.has(img.src)) return false;
            seen.add(img.src);
            return true;
          });
        };

        const extractPicObjects = (rawPics) => {
          if (!Array.isArray(rawPics)) return [];
          return rawPics.map((item) => {
            const url = typeof item === 'string'
              ? item
              : (item?.pic || item?.url || item?.src || item?.thumb || '');
            const src = resolveMediaUrl(url);
            return src ? { src, alt: item?.name || '答案图片' } : null;
          }).filter(Boolean);
        };

        const parseStructuredAnswer = (raw, isFillBlank = false) => {
          if (raw === undefined || raw === null || raw === '') {
            return { text: '', html: '', images: [] };
          }
          if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
            const rawHtml = String(raw);
            return {
              text: htmlToText(rawHtml),
              html: sanitizeRichHtml(rawHtml),
              images: extractImages(rawHtml)
            };
          }
          if (Array.isArray(raw)) {
            if (raw.length === 0) return { text: '', html: '', images: [] };
            const allPrimitives = raw.every((item) => typeof item === 'string' || typeof item === 'number');
            if (allPrimitives) {
              const parts = raw.map((item) => htmlToText(String(item)));
              const images = dedupeImageList(raw.flatMap((item) => extractImages(String(item))));
              const joined = isFillBlank && parts.length > 1
                ? parts.map((p, idx) => `(${idx + 1}) ${p}`).join(' ')
                : parts.join('、');
              const html = raw.map((item) => sanitizeRichHtml(String(item))).join(isFillBlank ? '<br>' : '、');
              return { text: joined, html, images };
            }
            const parsedItems = raw.map((item) => parseStructuredAnswer(item, false));
            const images = dedupeImageList(parsedItems.flatMap((item) => item.images));
            const texts = parsedItems.map((item) => item.text).filter((t) => t !== '');
            const text = isFillBlank && texts.length > 1
              ? texts.map((t, idx) => `(${idx + 1}) ${t}`).join(' ')
              : texts.join(isFillBlank ? ' / ' : '、');
            const html = parsedItems.map((item) => item.html).filter(Boolean).join('<br>');
            return { text, html, images };
          }
          if (typeof raw === 'object') {
            const picImages = dedupeImageList([
              ...extractPicObjects(raw.pics),
              ...extractPicObjects(raw.images),
              ...extractPicObjects(raw.attachments)
            ]);
            if (raw.content !== undefined || raw.text !== undefined || raw.value !== undefined) {
              const inner = parseStructuredAnswer(raw.content ?? raw.text ?? raw.value, isFillBlank);
              return {
                text: inner.text,
                html: inner.html,
                images: dedupeImageList([...inner.images, ...picImages])
              };
            }
            if (raw.answers !== undefined) {
              const inner = parseStructuredAnswer(raw.answers, true);
              return {
                text: inner.text,
                html: inner.html,
                images: dedupeImageList([...inner.images, ...picImages])
              };
            }
            const entries = Object.entries(raw)
              .filter(([, v]) => v !== undefined && v !== null && v !== '')
              .sort(([a], [b]) => (Number(a) || 0) - (Number(b) || 0));
            if (entries.length > 0) {
              const parts = [];
              const htmlParts = [];
              const images = [...picImages];
              entries.forEach(([key, val], idx) => {
                const parsed = parseStructuredAnswer(val, false);
                images.push(...parsed.images);
                if (parsed.text !== '') {
                  const label = /^\d+$/.test(key) ? `(${key})` : `(${idx + 1})`;
                  parts.push(entries.length > 1 ? `${label} ${parsed.text}` : parsed.text);
                }
                if (parsed.html) htmlParts.push(parsed.html);
              });
              return {
                text: parts.join(' '),
                html: htmlParts.join('<br>'),
                images: dedupeImageList(images)
              };
            }
            return { text: '', html: '', images: picImages };
          }
          return { text: '', html: '', images: [] };
        };

        const questions = problems.map((problem, index) => {
          const content = problem.content || {};
          const user = problem.user || {};
          const bodyHtml = content.Body || '';
          const typeText = content.TypeText || content.Type || '题目';
          const isFillBlank = /填空/.test(typeText) || Array.isArray(content.Blanks);
          const options = Array.isArray(content.Options) ? content.Options : [];
          const rawAnswer = (user.answer !== undefined && user.answer !== null && user.answer !== '')
            ? user.answer
            : (content.Answer ?? content.Blanks ?? '');
          const parsedAnswer = parseStructuredAnswer(rawAnswer, isFillBlank);
          const parsedMyAnswer = parseStructuredAnswer(user.my_answer, isFillBlank);
          const analysisHtml = content.Analysis || content.analysis || '';
          const titleText = htmlToText(bodyHtml);
          const titleImages = extractImages(bodyHtml);

          return {
            number: index + 1,
            type: typeText,
            title: titleText || (titleImages.length > 0 ? '图片题目' : ''),
            titleHtml: sanitizeRichHtml(bodyHtml),
            titleImages,
            options: options.map((option, optionIndex) => {
              const valueHtml = option.value || option.Value || '';
              const optImages = extractImages(valueHtml);
              const optText = htmlToText(valueHtml);
              return {
                label: option.key || option.Key || String.fromCharCode(65 + optionIndex),
                text: optText || (optImages.length > 0 ? '图片选项' : ''),
                html: sanitizeRichHtml(valueHtml),
                images: optImages
              };
            }),
            myAnswer: parsedMyAnswer.text,
            myAnswerHtml: parsedMyAnswer.html,
            myAnswerImages: parsedMyAnswer.images,
            correctAnswer: parsedAnswer.text,
            answer: parsedAnswer.text,
            answerHtml: parsedAnswer.html,
            answerImages: parsedAnswer.images,
            analysis: htmlToText(analysisHtml),
            analysisHtml: sanitizeRichHtml(analysisHtml),
            analysisImages: extractImages(analysisHtml),
            score: user.my_score ?? '',
            maxScore: content.score ?? ''
          };
        }).filter((question) => question.title || question.titleImages.length > 0 || question.options.length > 0 || question.answer);

        if (questions.length === 0) {
          return { success: false, error: '当前作业节点没有返回可导出的题目' };
        }

        return {
          success: true,
          data: {
            title: title || exerciseData.exercise_name || '长江雨课堂作业',
            platform: 'yuketang',
            yuketangFontUrl: exerciseFontUrl,
            questions,
            totalCount: questions.length
          }
        };
      } catch (error) {
        return { success: false, fatal: true, error: error.message };
      }
    },
    args: [classroomId, exerciseId]
  });

  const response = result?.result ?? { success: false, error: '作业抓取脚本注入失败' };
  if (!response.success) return response;

  // 保留作业接口的题干和选项，仅从当前作业的复习题卡补充作答和解析。
  const sections = await runYuketangAiExerciseExtractorInAllFrames(tabId, {
    path: `/v2/web/iframe-exercise/${classroomId}/${exerciseId}`,
    count: response.data.totalCount
  });
  const failure = sections.find(({ result }) => result?.recognized && !result.success);
  if (failure) return failure.result;

  const homework = pickBestFrameResponse(sections);
  if (!homework) return response;

  const byNumber = new Map(homework.data.questions.map((question) => [question.number, question]));
  const questions = response.data.questions;
  if (byNumber.size !== questions.length || questions.some(({ number }) => !byNumber.has(number))) {
    return { success: false, error: '页面题号与作业题目不一致，请刷新作业页面后重试导出' };
  }
  response.data.questions = questions.map((question) => {
    const merged = { ...question, ...byNumber.get(question.number) };
    if (merged.type === '判断题' && /^(正确|错误)$/.test(merged.answer)) {
      merged.options = merged.options.map((option) => {
        if (!/^(true|false)$/i.test(option.label)) return option;
        return { ...option, label: option.label.toLowerCase() === 'true' ? 'A' : 'B' };
      });
      merged.correctLabels = merged.options.filter((option) => option.text === merged.answer).map((option) => option.label);
    }
    return merged;
  });
  return response;
}

// 注入 MAIN world，调用 cards detlist API 提取题目
async function extractYuketangCards(tabId, url) {
  // 从 URL 解析 cards_id 和 classroom_id
  const m = url.match(/\/studentCards\/(\d+)\/(\d+)/);
  const params = new URLSearchParams(new URL(url).search);
  const classroomId = params.get('classroom_id') || (m && m[1]) || '';
  const cardsId = m ? m[2] : '';

  if (!cardsId) {
    return { success: false, error: '无法从 URL 解析课件 ID，请确认在 studentCards 页面' };
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (cardsId, classroomId) => {
      // 从 shape 提取纯文本（Paragraphs → Lines → Texts → Text）
      function shapeText(shape) {
        if (!shape) return '';
        const lines = [];
        for (const para of shape.Paragraphs ?? []) {
          for (const line of para.Lines ?? []) {
            const t = (line.Texts ?? []).map(t => t.Text ?? '').join('');
            if (t.trim()) lines.push(t.trim());
          }
        }
        return lines.join('\n');
      }

      function resolveCardUrl(raw) {
        const val = String(raw || '').trim();
        if (!val) return '';
        try { return new URL(val, location.href).href; } catch (error) { return ''; }
      }

      function shapeImages(shape) {
        if (!shape || typeof shape !== 'object') return [];
        const urls = [];
        const pushUrl = (u) => {
          const resolved = resolveCardUrl(u);
          if (resolved && !urls.includes(resolved)) urls.push(resolved);
        };
        for (const key of ['URL', 'Url', 'url', 'Src', 'src', 'ImageURL', 'ImageUrl', 'Pic', 'pic']) {
          if (typeof shape[key] === 'string') pushUrl(shape[key]);
        }
        if (Array.isArray(shape.Images)) {
          shape.Images.forEach((img) => pushUrl(typeof img === 'string' ? img : (img?.URL || img?.url || img?.src)));
        }
        return urls.map((src) => ({ src, alt: '题目图片' }));
      }

      function formatCardAnswer(raw, isFill) {
        if (raw === undefined || raw === null || raw === '') return '';
        if (typeof raw === 'string' || typeof raw === 'number') return String(raw);
        if (Array.isArray(raw)) {
          const items = raw.map((item) => formatCardAnswer(item, false)).filter((v) => v !== '');
          if (isFill && items.length > 1) return items.map((v, i) => `(${i + 1}) ${v}`).join(' ');
          return items.join('、');
        }
        if (typeof raw === 'object') {
          const entries = Object.entries(raw)
            .filter(([, v]) => v !== undefined && v !== null && v !== '')
            .sort(([a], [b]) => (Number(a) || 0) - (Number(b) || 0));
          return entries
            .map(([k, v], i) => {
              const txt = formatCardAnswer(v, false);
              if (!txt) return '';
              return entries.length > 1 ? `(${/^\d+$/.test(k) ? k : i + 1}) ${txt}` : txt;
            })
            .filter(Boolean)
            .join(' ');
        }
        return '';
      }

      const PTYPES = { 0: '单选题', 1: '多选题', 2: '填空题', 3: '主观题', 4: '投票题', 5: '判断题' };

      try {
        const base = location.origin;
        const resp = await fetch(
          `${base}/v2/api/web/cards/detlist/${cardsId}?classroom_id=${classroomId}`,
          { credentials: 'include', headers: { 'xtbz': 'ykt', 'xt-agent': 'web' } }
        );
        if (!resp.ok) throw new Error(`API ${resp.status}`);
        const json = await resp.json();
        const body = json.data ?? json;
        const title = body.Title || `课件_${cardsId}`;
        const slides = body.Slides ?? [];

        const questions = slides
          .filter(s => s.problem_result?.answer || s.Problem?.ProblemID)
          .map((s, idx) => {
            const pr = s.problem_result ?? {};
            const type = PTYPES[pr.problem_type ?? s.Problem?.ProblemType] ?? '题目';
            const isFill = type === '填空题';
            const answer = formatCardAnswer(pr.answer ?? s.Problem?.Answer ?? s.Problem?.Blanks, isFill);
            const myAnswer = formatCardAnswer(pr.my_answer, isFill);
            const bodyValues = Object.values(s.ProblemBodys ?? {});
            const stem = bodyValues.map(shapeText).filter(Boolean).join('\n');
            const titleImagesMap = new Map();
            const addImg = (img) => {
              if (img?.src && !titleImagesMap.has(img.src)) titleImagesMap.set(img.src, img);
            };
            bodyValues.forEach((sh) => shapeImages(sh).forEach(addImg));
            (s.Shapes ?? []).forEach((sh) => shapeImages(sh).forEach(addImg));
            if (titleImagesMap.size === 0 && !stem) {
              const cover = resolveCardUrl(s.Cover || s.Thumbnail || s.Pic);
              if (cover) addImg({ src: cover, alt: '课件题目图片' });
            }
            const titleImages = Array.from(titleImagesMap.values());
            const options = (s.Problem?.Bullets ?? []).map(b => {
              const contents = Array.isArray(b.Contents)
                ? b.Contents
                : Object.values(b.Contents ?? {});
              const text = contents.map(c => shapeText(c)).filter(Boolean).join(' ');
              const images = contents.flatMap(c => shapeImages(c));
              return { label: b.Label ?? '', text: text || (images.length ? '图片选项' : ''), images };
            });
            return {
              number: idx + 1,
              type,
              title: stem || (titleImages.length ? '图片题目' : ''),
              titleImages,
              options,
              myAnswer,
              correctAnswer: answer,
              answer,
              analysis: ''
            };
          });

        if (questions.length === 0) {
          return { success: false, error: '当前习题集没有返回可导出的题目' };
        }

        return {
          success: true,
          data: { title, platform: 'yuketang', questions, totalCount: questions.length }
        };
      } catch (e) {
        return { success: false, error: e.message };
      }
    },
    args: [cardsId, classroomId]
  });

  return result?.result ?? { success: false, error: '脚本注入失败' };
}

// 生成题目 HTML 并触发下载
function downloadQuizHTML(data) {
  const { title, questions } = data;
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Error('没有可导出的题目');
  }
  const CORRECT_COLOR = '#2e7d32';
  const yuketangFontUrl = data.yuketangFontUrl || 'https://fe-static-yuketang.yuketang.cn/fe_font/product/exam_font_239fdcc493de4ef5a4d14835f3a0243c.ttf';
  const ts = new Date().toLocaleString('zh-CN');

  const items = questions.map(q => {
    const optsHTML = (q.options || []).length
      ? '<div class="opts">' +
        (q.options || []).map(o => {
          const ok = q.correctLabels
            ? q.correctLabels.includes(o.label)
            : String(q.answer || q.correctAnswer || '').toUpperCase().includes(String(o.label || '').toUpperCase());
          return `<div class="opt${ok ? ' correct' : ''}">
            <span class="lbl">${escHtml(o.label)}</span>
            <span>${renderRichContent(o.html, o.text, o.images)}</span>
          </div>`;
        }).join('') +
        '</div>'
      : '';
    const optionGroupsHTML = (q.optionGroups || []).length
      ? '<div class="opts">' +
        (q.optionGroups || []).map(group => `
          <div class="group">
            <div class="group-title">${escHtml(group.number || '')} 选项</div>
            ${(group.options || []).map(o => `<div class="opt">
              <span class="lbl">${escHtml(o.label)}</span>
              <span>${renderRichContent(o.html, o.text, o.images)}</span>
            </div>`).join('')}
          </div>
        `).join('') +
        '</div>'
      : '';
    const answer = q.correctAnswer !== undefined && q.correctAnswer !== null && q.correctAnswer !== '' ? q.correctAnswer : q.answer;
    const hasText = (value) => value !== undefined && value !== null && value !== '';

    return `<div class="q">
  <div class="qhead">
    <span class="qnum">第 ${escHtml(q.number)} 题</span>
    <span class="qtype">${escHtml(q.type)}</span>
  </div>
  <div class="stem">${renderRichContent(q.titleHtml, q.title, q.titleImages)}</div>
  ${optsHTML}
  ${optionGroupsHTML}
  ${hasText(q.myAnswer) || q.myAnswerImages?.length ? `<div class="mine">我的答案：${renderRichContent(q.myAnswerHtml, q.myAnswer, q.myAnswerImages)}</div>` : ''}
  ${hasText(answer) || q.answerImages?.length ? `<div class="ans">正确答案：${renderRichContent(q.answerHtml, answer, q.answerImages)}</div>` : ''}
  ${hasText(q.analysis) || q.analysisImages?.length ? `<div class="analysis">解析：${renderRichContent(q.analysisHtml, q.analysis, q.analysisImages)}</div>` : ''}
</div>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<title>${escHtml(title)} — 随堂题目</title>
<style>
  @font-face{font-family:exam-data-decrypt-font;src:url("${escCssUrl(yuketangFontUrl)}") format("truetype");font-weight:normal;font-style:normal;font-display:block}
  .xuetangx-com-encrypted-font{font-family:exam-data-decrypt-font,"Times New Roman","方正仿宋_GB2312","FangSong_GB2312","FangSong","STFangsong",serif}
  *,*::before,*::after{box-sizing:border-box}
  body{font-family:"Times New Roman","方正仿宋_GB2312","FangSong_GB2312","FangSong","STFangsong",serif;
       max-width:860px;margin:0 auto;padding:24px 16px;background:#f7f7f8;color:#333;line-height:1.7}
  h1{color:#1a1a2e;border-bottom:3px solid #4a90e2;padding-bottom:12px;margin-bottom:6px;font-size:22px}
  .meta{color:#999;font-size:13px;margin-bottom:24px}
  .q{background:#fff;border:1px solid #e8e8e8;border-radius:10px;padding:18px 20px;
     margin-bottom:20px;box-shadow:0 2px 8px rgba(0,0,0,.04)}
  .qhead{display:flex;align-items:center;gap:10px;margin-bottom:12px}
  .qnum{font-weight:700;font-size:16px;color:#1a1a2e}
  .qtype{font-size:11px;background:#eef3fb;color:#4a90e2;padding:2px 8px;border-radius:10px;font-weight:600}
  .stem{font-size:16px;font-weight:500;margin-bottom:16px;white-space:pre-wrap;line-height:1.8}
  .rich{white-space:pre-wrap}
  .opts{display:flex;flex-direction:column;gap:8px;margin-bottom:14px}
  .group{display:flex;flex-direction:column;gap:8px}
  .group-title{font-weight:700;color:#555;margin:6px 0 2px}
  .opt{display:flex;align-items:flex-start;gap:12px;padding:10px 14px;
       background:#f9f9f9;border:1px solid #eee;border-radius:8px;font-size:15px}
  .opt.correct{background:#f0faf0;border-color:#81c784;color:${CORRECT_COLOR}}
  .lbl{font-weight:700;min-width:22px;flex-shrink:0}
  .mine{background:#f5f5f5;color:#555;border-radius:6px;
       padding:10px 14px;font-size:14px;margin-top:10px}
  .ans{background:#e8f5e9;color:${CORRECT_COLOR};border-radius:6px;
       padding:10px 14px;font-size:14px;margin-top:10px}
  .analysis{background:#fff8e1;color:#795548;border-radius:6px;
            padding:10px 14px;font-size:13px;margin-top:8px}
  .img-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}
  .img-list img,.rich img{max-width:100%;height:auto;border:1px solid #eee;border-radius:6px;background:#fff}
  .ocr-text{margin-top:8px;padding:8px 10px;background:#f0f7ff;border-left:3px solid #4a90e2;border-radius:4px;font-size:14px;color:#1e293b;white-space:pre-wrap}
  .ocr-inline{color:#1e293b;white-space:pre-wrap}
  .print-btn{position:fixed;top:16px;right:16px;background:#4a90e2;color:#fff;
             border:none;border-radius:8px;padding:10px 20px;font-size:14px;
             font-weight:600;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2);z-index:999}
  .print-btn:hover{background:#357abd}
  @media print{
    .print-btn{display:none}
    body{background:#fff;padding:0}
    .q{box-shadow:none;border:1px solid #ddd;break-inside:avoid}
  }
</style></head>
<body>
<button class="print-btn" onclick="window.print()">🖨️ 打印 / 导出 PDF</button>
<h1>📝 ${escHtml(title)} — 随堂题目</h1>
<p class="meta">共 ${questions.length} 道题 · 导出时间：${ts}</p>
${items}
</body></html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: `${sanitizeFilename(title)}_题目.html`
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderHtmlImages(images, className = 'img-list') {
  const list = Array.isArray(images) ? images : [];
  if (list.length === 0) {
    return '';
  }

  return `<div class="${className}">` + list.map((image) => {
    const raw = image?.dataUrl || image?.src;
    const src = escHtml(safeExportUrl(raw, true));
    const alt = escHtml(image.alt || '题目图片');
    return src ? `<img src="${src}" alt="${alt}">` : '';
  }).join('') + '</div>';
}

function renderRichContent(html, fallbackText, images) {
  const existing = document.createElement('div');
  existing.innerHTML = html || '';
  const dataUrlBySrc = new Map(
    (Array.isArray(images) ? images : [])
      .filter((img) => img?.src && img?.dataUrl)
      .map((img) => [img.src, img.dataUrl])
  );
  existing.querySelectorAll('script, style, noscript, template, iframe, object, embed, form, input, button, meta, link, base').forEach((node) => node.remove());
  existing.querySelectorAll('*').forEach((element) => {
    Array.from(element.attributes).forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      if (!['class', 'src', 'href', 'alt', 'title', 'colspan', 'rowspan'].includes(name)) {
        element.removeAttribute(attribute.name);
      } else if (name === 'src' || name === 'href') {
        const candidate = name === 'src' && dataUrlBySrc.has(attribute.value)
          ? dataUrlBySrc.get(attribute.value)
          : attribute.value;
        const safe = safeExportUrl(candidate, name === 'src');
        if (safe) element.setAttribute(name, safe);
        else element.removeAttribute(name);
      }
    });
  });
  const content = html ? `<div class="rich">${existing.innerHTML}</div>` : escHtml(fallbackText ?? '');
  const sources = new Set(Array.from(existing.querySelectorAll('img')).map((image) => image.getAttribute('src')));
  const extraImages = (Array.isArray(images) ? images : []).filter((image) => {
    if (!image) return false;
    return !sources.has(image.src) && (!image.dataUrl || !sources.has(image.dataUrl));
  });
  return `${content}${renderHtmlImages(extraImages)}`;
}

function buildQuizMarkdown(data) {
  const { title, questions } = data;
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Error('没有可导出的题目');
  }
  const hasVal = (v) => v !== undefined && v !== null && v !== '';
  const mdImages = (images) => (images || [])
    .map((img) => {
      const url = safeExportUrl(img?.src, true);
      if (!url) return '';
      return `![${(img.alt || '题目图片').replace(/[\[\]]/g, '')}](${url})`;
    })
    .filter(Boolean);

  const lines = [`# ${title || '题目导出'}`, '', `共 ${questions.length} 道题`, ''];
  for (const q of questions) {
    const scorePart = hasVal(q.score) ? `（得分：${q.score}）` : '';
    lines.push(`## ${q.number}. [${q.type || '题目'}]${scorePart}`);
    lines.push('');
    if (hasVal(q.title)) {
      lines.push(String(q.title));
    }
    const titleImgs = mdImages(q.titleImages);
    if (titleImgs.length) lines.push('', ...titleImgs);

    if (Array.isArray(q.options) && q.options.length > 0) {
      lines.push('');
      for (const opt of q.options) {
        lines.push(`- **${opt.label}.** ${opt.text ?? ''}`);
        const optImgs = mdImages(opt.images);
        if (optImgs.length) lines.push(...optImgs.map((s) => `  ${s}`));
      }
    }

    if (Array.isArray(q.optionGroups) && q.optionGroups.length > 0) {
      for (const group of q.optionGroups) {
        lines.push('', `**${group.number || ''} 选项**`);
        for (const opt of group.options || []) {
          lines.push(`- **${opt.label}.** ${opt.text ?? ''}`);
        }
      }
    }

    if (hasVal(q.myAnswer) || q.myAnswerImages?.length) {
      lines.push('', `**我的答案：** ${hasVal(q.myAnswer) ? q.myAnswer : ''}`);
      lines.push(...mdImages(q.myAnswerImages));
    }

    const answer = hasVal(q.correctAnswer) ? q.correctAnswer : q.answer;
    if (hasVal(answer) || q.answerImages?.length) {
      lines.push('', `**正确答案：** ${hasVal(answer) ? answer : ''}`);
      lines.push(...mdImages(q.answerImages));
    }

    if (hasVal(q.analysis) || q.analysisImages?.length) {
      lines.push('', `**解析：** ${hasVal(q.analysis) ? q.analysis : ''}`);
      lines.push(...mdImages(q.analysisImages));
    }

    lines.push('', '---', '');
  }
  return lines.join('\n');
}

function downloadQuizMarkdown(data) {
  const md = buildQuizMarkdown(data);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: `${sanitizeFilename(data.title)}_题目.md`
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function safeExportUrl(value, image = false) {
  const url = String(value ?? '').trim();
  if (/^https?:\/\//i.test(url) || (image && /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,/i.test(url))) return url;
  return '';
}

function escCssUrl(url) {
  return String(url || '').replace(/["\\\n\r]/g, '');
}

function sanitizeFilename(name) {
  return String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().substring(0, 100) || '题目';
}
