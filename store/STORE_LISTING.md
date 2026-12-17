# Microsoft Edge / Chrome 扩展商店上架指南与提交材料

本文档提供 Microsoft Edge Add-ons 与 Chrome Web Store 的打包步骤、商店文案和权限说明。提交前请核对当前开发者后台要求。

---

## 一、生成干净的商店上架包（一键命令）

在项目根目录执行：

```bash
npm run package
```

命令会自动完成：
1. 重新编译 `background/service-worker.js`
2. 检查 `manifest.json` 和运行文件（顶层 `icons.128`、无 `<all_urls>` 暴露、所有运行文件齐全）
3. 输出纯净上架包至：`dist/chaoxing-exporter-v<版本号>-store.zip`（仅包含运行必需的 14 个文件，不含 `tests/`、`node_modules/`、`py_exporter/`、`.git/`）

上传到 Edge / Chrome 开发者后台时，直接上传该 `.zip` 文件即可。

---

## 二、商店基础信息（可直接复制粘贴）

### 扩展名称（Extension Name）
`KK 星题目导出助手`

### 简短描述（Short Description，≤ 132 字符）
- 中文：`从学习通、雨课堂、课堂派、智慧树、智慧职教与人卫题库导出题目（含填空与视觉识图），保存为 Word、HTML/PDF 或 Markdown`
- English：`Export study questions as Word, HTML or Markdown, with optional image and formula recognition using your own API.`

### 详细描述（Detailed Description）
```text
KK 星题目导出助手是一款专为个人学习与离线复习设计的浏览器扩展，支持将已访问的课程作业、测验与试卷题目一键导出为排版整洁的本地文档。

【核心特性】
1. 多平台全面适配
   - 学习通（超星）：作业详情、测验、试卷页，支持加密字体解析与多空填空编号
   - 长江雨课堂 / 学堂在线：AI 学习空间作业、习题集（studentCards）、考试结果页，支持分页作业自动读取
   - 课堂派：测试、作业详情页（含填空题与图片题）
   - 智慧树（知到）：作业、考试试卷页
   - 智慧职教：学习空间已批改作业详情页
   - 人卫题库（中国医学教育题库）：在 tk.ipmph.com 的试卷详情页导出 A1、A2、A3、A4、B1、X 型题、填空题和主观题，保留共用题干引用、共用选项及页面提供的答案、解析和图片

2. 题型与图片支持
   - 覆盖单选、多选、判断、填空、简答、名词解释、论述等题型
   - 保留题干填空空位（____）、多空编号、个人作答、标准答案、得分与解析
   - 支持纯图片题干、图片选项、答案与解析图片，并自动处理防盗链与格式转换

3. 进度与独立窗口
   - 可在独立窗口中查看导出进度，重新打开扩展时可查看最近一次导出摘要并清除记录

4. 可选视觉大模型图片转文字（OCR）
   - 支持配置任意 OpenAI 兼容视觉接口（OpenAI、通义千问、Gemini、智谱、硅基流动或本机免费离线 Ollama）
   - 支持点击「拉取模型」实时获取 API 源最新可用模型
   - 识别中文印刷体与数学、物理、化学公式（LaTeX），支持「识别文字 + 保留原图」与「仅保留识别文字」双模式

5. 三种导出格式
   - Word（.docx）：适合直接编辑与打印
   - HTML / PDF（.html）：离线可读，打开后一键打印另存为高清 PDF
   - Markdown（.md）：适合导入 Obsidian、Notion、Anki 整理错题本

【隐私与合规说明】
- 扩展在本地生成文件。视觉识图默认关闭。开启后，题干、选项、个人作答、参考答案和解析中的图片会直接发给用户指定的视觉接口，不经过开发者服务器。
- 本扩展仅提供读取与导出归档功能，不包含任何自动作答或提交功能，仅供个人学习与复习归档使用。
```

### 分类与标签
- **Category（分类）**：`Education`（教育）或 `Productivity`（效率工具）
- **隐私政策链接（Privacy Policy URL）**：
  `https://github.com/kknow12138/CHAOXING_exporter/blob/main/PRIVACY.md`

---

## 三、单一用途声明（Single Purpose — Chrome 商店必填）

- **English**：
  > Export exercise, homework, and exam questions from supported online learning platforms (Chaoxing, Yuketang, Ketangpai, Zhihuishu, ICVE and IPMPH) into local Word, HTML/PDF, or Markdown files for offline personal study and review, with optional user-configured Vision OCR for question images.
- **中文备选**：
  > 将支持的在线学习平台（学习通、雨课堂、课堂派、智慧树、智慧职教、人卫题库）中的题目导出为本地 Word、HTML/PDF 或 Markdown 文件以便个人离线复习，并支持用户可选配置视觉大模型识别题目图片文字。

---

## 四、权限审核说明（Permission Justifications — 直接复制粘贴）

| 权限 | 审核填写理由（English — 适用于 Chrome / Edge 审核表） |
| :--- | :--- |
| **`activeTab`** | Used to detect whether the currently active tab is a supported learning platform page and read the tab URL/ID when the user opens the popup or starts an export. The standalone extension window also checks the active tab URL on tab changes and page loads to recognize supported sites. |
| **`scripting`** | Used to inject the local question parser and font-decryption helper into the active learning page (and its embedded exercise iframes) only when the user clicks Export, as well as to convert same-origin/blob question images to data URLs for offline Word/HTML embedding. |
| **`downloads`** | Used to save the locally generated Word (.docx), HTML (.html), or Markdown (.md) study document to the user's computer via Chrome/Edge download dialog. |
| **`storage`** | Used to store the user's optional Vision LLM OCR configuration (API Base URL, API Key, model name, and image export mode) and the latest export status, including progress, format, counts, timestamps and error messages, locally in `chrome.storage.local`. |
| **`host_permissions`** | Used to read assignments and embedded frames on supported learning platforms, process course fonts locally and fetch question images. The *.ipmph.com permission supports the question bank at tk.ipmph.com, including shared question stems, answer choices, images and explanations. The *.edu.cn pattern covers university-hosted pages across multiple schools. Content scripts initialize on matching pages before export. |
| **`optional_host_permissions`** | Requested on-demand only when the user explicitly configures and tests/uses a custom OpenAI-compatible Vision API endpoint (such as DashScope, OpenAI, Gemini, or local Ollama) for optional image-to-text recognition. |
| **Remote Code（远程代码）** | **选择 "No, I am not using Remote code"** — 所有 JS 逻辑与 `docx` 库均打包在扩展本地文件中，不加载任何远程脚本。 |

### 数据使用声明（Privacy Practices / Data Usage）
- 根据各商店当前表单和版本的实际行为逐项申报，区分本地处理、保存配置和发送至第三方接口的数据。开发者没有自建服务器，用户仍可选择向其他服务商发送数据。
- 核对网页内容、用户提供的认证信息和数据用途等项目。扩展在本机保存视觉识别配置，拉取模型、测试连接和识别图片时会向配置的接口发送请求，有密钥时会随请求提供。测试使用内置样图。
- 视觉识图默认关闭。用户启用并导出时，识别范围包括题干、选项、个人作答、参考答案及解析图片。说明图片用途和接收方，并核对表单、商店说明和[隐私政策](../PRIVACY.md)是否一致。

---

## 五、视觉素材准备清单

上传商店前需要准备以下图片（均为 PNG/JPG，无圆角白边即可）：
1. **商店图标（Icon）**：`128×128` 可直接使用 [assets/icon128.png](../assets/icon128.png)，Edge 商店推荐的 `300×300` PNG 已直接生成在 [store/icon300.png](icon300.png)。
2. **界面截图（Screenshots，Chrome 至少 1 张，Edge 可选，建议 3~4 张）**：尺寸 **`1280×800`**（Chrome 与 Edge 通用）：
   - 截图 1：弹窗「题目导出」主界面（打开在学习通/雨课堂页面，显示顶部「已识别」高亮效果）
   - 截图 2：弹窗「视觉识图」配置页（展示模型拉取与本地 Ollama 引导）
   - 截图 3：弹窗「使用指南」页
   - 截图 4：导出的 Word / HTML 排版效果（可基于现有 `assets/use-step3.png` 制作 1280×800 展示图）
3. **宣传磁贴（Small Promo Tile，Chrome 商店推荐 / Edge 可选）**：`440×280` PNG。

---

## 六、上架操作步骤

### 路线 A：Microsoft Edge Add-ons
1. 打开 [Microsoft Partner Center - Edge 扩展](https://partner.microsoft.com/dashboard/microsoftedge/overview)，按后台提示完成开发者注册。
2. 点击 **「新建扩展」** → 上传 `dist/chaoxing-exporter-v<版本号>-store.zip`。
3. 在「属性」中选择适合的教育或效率分类，在「隐私」中填写单一用途、权限理由、数据使用情况和隐私政策 URL。
4. 在「商店列表」添加「简体中文」（必要时加 English），粘贴上方描述与截图。
5. 在「提交说明（Notes for certification）」中补充授权测试账号、作业入口与复现步骤。可附上以下说明。
   > This extension exports study materials from Chaoxing, Yuketang, Ketangpai, Zhihuishu, ICVE and IPMPH for offline review. To test IPMPH, open a completed paper on tk.ipmph.com (viewPaper), select 人卫题库 and compare shared stems, answer choices and explanations with the original page. Open a completed assignment, select Word in the extension and click the matching platform button. Save the file and check the exported questions. Reopen the popup to see or clear the last export summary. The top bar also opens a standalone window. Document generation runs locally. The optional Vision OCR feature is disabled by default and requires the user's own OpenAI-compatible Vision API endpoint or local Ollama server. When enabled, images in questions, options, submitted answers, reference answers and explanations are sent to that endpoint.
6. 提交审核，跟踪开发者后台的审核状态。

### 路线 B：Chrome Web Store（覆盖全部 Chrome 用户）
1. 打开 [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)，按后台提示完成开发者注册。
2. 点击 **「新增内容（New Item）」** → 上传同一份 `dist/chaoxing-exporter-v<版本号>-store.zip`。
3. 依次填写 **商品详情**、**隐私权做法**（粘贴上方 Single Purpose 与各权限说明）、**隐私政策链接** → 点击「提交审核」。
4. 在开发者后台查看审核结果。
