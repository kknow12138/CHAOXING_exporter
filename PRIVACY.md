# KK 星题目导出助手隐私政策 / Privacy Policy

生效日期 / Effective date 2026-12-19

## 中文说明

本政策适用于「KK 星题目导出助手」（原名「题目导出助手」）及「KK 星题目导出助手 Pro」浏览器扩展。扩展在浏览器中生成 Word、HTML 或 Markdown 文件，供个人复习和归档。开发者不设数据接收服务器，不收集或出售个人数据。扩展不含广告追踪或第三方统计工具。

### 普通导出

从 v1.6.0 起，扩展也会在匹配的 `ipmph.com` 页面运行内容脚本，用于支持人卫题库（`tk.ipmph.com`）的试卷导出。

扩展会在匹配的学习平台页面初始化字体解析。打开弹窗时，扩展根据当前标签页的网址识别平台。点击「导出」后，扩展读取题干、选项、个人作答、参考答案、得分、解析及相关图片，并将生成的文件保存到你选择的位置。

扩展可能向学习平台和资源提供方请求作业数据、字体和图片。内置字形映射表加载失败时，扩展会尝试从 `forestpolice.org` 获取备用映射表。未启用图片转文字时，普通导出不调用视觉模型。

### 可选视觉识图

**识图默认关闭。** 启用后导出时，扩展会将题干、选项、个人作答、参考答案和解析中的图片连同模型名称和识别提示词直接发送至你配置的接口，用于识别文字和公式。图片内可见的个人信息也会随图片发送。使用前请检查图片内容和接口地址。

- **拉取模型**会向配置的服务请求模型列表。**测试连接**会发送扩展内置的测试图片和简短提示词。这两项操作均可独立于导出使用。
- 如果填写了 API Key，扩展会用它向配置的接口进行身份验证。开发者不接收这些请求或密钥。第三方服务如何保存、处理请求数据取决于该服务的政策。
- 选择本机 Ollama 地址时，识别请求会发送到本机服务。学习平台资源仍可能需要联网加载。

### 整页识题与 OpenRouter 登录（Pro v2.1.0 起）

点击滚动截取或追加当前屏时，扩展使用 `activeTab` 和 `scripting` 在当前网页截取可见区域。截图可能包含姓名、头像、题目、答案、作答或其他无关内容。发送前请检查预览并移除不需要的截图。截图和校对草稿仅保留在扩展窗口内存中，点击「清空」或关闭窗口可移除本地副本。

整页识题独立于图片转文字开关。只有点击「确认发送并识别」才会向显示的模型接口发送截图、模型名称和转录提示词。相邻批次可能重复发送一屏。使用云端服务时，模型服务商及其下游提供方可能处理截图，适用其隐私及收费规则。清空本机内容不会撤销已发出的请求。

可选的 OpenRouter 登录使用 `identity` 打开官方授权页，交换授权码后将密钥保存在浏览器的 `chrome.storage.session` 中，仅用于 OpenRouter 官方接口。插件不读取账号密码。退出插件内的登录或结束浏览器会话会清除本机凭据。需要撤销远端密钥时请前往 [OpenRouter 密钥管理](https://openrouter.ai/settings/keys)。

### Pro 复习册与离线授权

从 v2.0.0 起，扩展在浏览器内筛选错题、统计作答情况并排版。题集范围、答案位置、排版预设、字体、字号、行距和页边距保存在本机。可在「排版」页恢复默认设置。

激活时，扩展在本机验证签名，并在浏览器本地存储中保存当前授权码原文，以及按授权编号区分的档位和首次激活时间。授权码可包含持有人、授权编号、签发时间、有效期及已授权功能。扩展不会把这些信息发送给开发者或视觉识图服务。季卡从首次激活起计算三个自然月。「移除授权」会清除当前授权码，保留首次激活记录，以便重新激活时沿用原到期时间。如需清除全部本地记录，可卸载扩展，这也会清除扩展设置。请自行妥善保存授权码，不要在公开反馈中粘贴。

### 本地配置与权限

- 扩展在本机保存最近一次导出的任务状态，包括平台、格式、题目数量、进度、时间、识图统计及可能的错误提示。重新打开弹窗时可查看进度或上次导出摘要。新任务会覆盖原记录，也可在「上次导出记录」旁点击「清除」。清除记录不会删除已下载的文件。
- 使用独立窗口时，扩展会在切换或加载标签页时检查普通浏览器窗口中当前活动标签页的网址，以识别支持的学习平台。

- `storage` 用于将识图开关、API 地址、手动填写的 API Key、模型名称和图片处理模式保存在当前浏览器的 `chrome.storage.local` 中。关闭识图会停止导出时的识图请求，已保存的配置仍会保留。要移除密钥，请清空密钥输入框并点击「保存配置」。
- `activeTab`、`scripting` 和学习平台站点权限用于识别当前平台、读取作业页面和嵌入式题卡，以及加载导出所需资源。扩展按需申请访问配置的视觉 API 站点的权限。
- `downloads` 用于保存导出文件。已下载的文档由你自行保管和删除。

如有疑问，请通过 [GitHub Issues](https://github.com/kknow12138/CHAOXING_exporter/issues) 联系开发者。公开反馈时请隐去密钥、个人信息和私人作业内容。

---

## English

This policy covers the “KK 星题目导出助手” browser extension, formerly called “题目导出助手” (Question Exporter), and its Pro edition. It creates Word, HTML and Markdown files in your browser for personal study and archiving. The developer operates no server to receive your data and does not collect or sell personal data. The extension contains no advertising trackers or third-party analytics.

### Standard export

Starting with v1.6.0, content scripts also run on matching `ipmph.com` pages to support paper exports from the IPMPH question bank at `tk.ipmph.com`.

The extension initializes font processing on matching learning platform pages. When you open the popup, it uses the current tab URL to identify the platform. When you select Export, it reads questions, options, your responses, reference answers, scores, explanations and related images, then saves the document to the location you choose.

The extension may request assignment data, fonts and images from learning platforms and resource hosts. If the bundled glyph map fails to load, it tries to retrieve a fallback map from `forestpolice.org`. Standard exports do not call a vision model unless image OCR is enabled.

### Optional vision OCR

**OCR is off by default.** When you enable it and export, the extension sends images from questions, options, your responses, reference answers and explanations directly to your chosen endpoint, along with the model name and recognition prompts. The service uses these inputs to recognize text and formulas. Check the endpoint and images first, since any personal information visible in the images will also be sent.

- Fetching models requests a list from the configured service. Testing the connection sends a built-in sample image and a short prompt. You can use either action independently of an export.
- If you provide an API key, the extension uses it to authenticate requests to your chosen endpoint. The developer does not receive these requests or keys. The service provider's policies govern its handling and retention of request data.
- With a local Ollama endpoint, recognition requests go to the local service. Loading learning platform resources may still require network access.

### Screen recognition and OpenRouter sign-in (Pro v2.1.0 and later)

When you request a single capture or scrolling capture, the extension uses `activeTab` and `scripting` on the active web page. Screenshots can include names, profile pictures, questions, answers and unrelated material. Review them and remove unwanted images before sending. Captures and edits stay in the extension window’s memory until you clear them or close the window.

Screen recognition is separate from the image OCR toggle. Only confirming the send action transmits screenshots, model name and transcription instructions to the displayed endpoint. Adjacent batches may repeat one screenshot. Cloud services and downstream model providers may process the images under their privacy and billing policies. Clearing local data cannot recall submitted requests.

Optional OpenRouter sign-in uses `identity` to open the provider’s authorization page. The extension exchanges the authorization code for a key stored in `chrome.storage.session` and used exclusively for OpenRouter. It does not read your password. Signing out of the extension or ending the browser session clears the local credential. Revoke remote keys separately in [OpenRouter settings](https://openrouter.ai/settings/keys).

### Pro study booklets and offline licensing

Starting with v2.0.0, the extension filters incorrect answers, computes review statistics and formats booklets in the browser. It stores your question scope, answer placement, layout preset, fonts, size, spacing and margins locally. You can reset these choices in the Layout tab.

When you activate Pro, the extension verifies the signature locally and saves the active license code along with the plan and first activation time for each license ID in browser local storage. Codes may contain a holder name, ID, issue date, validity period and enabled features. The extension does not send this information to the developer or an OCR service. A quarterly plan lasts three calendar months from first activation. Removing a license clears the current code but retains the activation record so reactivating it preserves its original expiry. Uninstalling the extension clears its local records and settings. Keep a private copy of your code and omit it from public reports.

### Local settings and permissions

- The extension stores the latest export status locally, including the platform, format, question count, progress, timestamps, OCR counts and any error message. Reopening the popup shows the progress or the last export summary. A new export replaces the record. You can also select Clear next to the last export summary. Clearing it does not delete downloaded files.
- In standalone mode, the extension checks the active tab URL in a regular browser window when tabs change or load to identify supported learning platforms.

- `storage` saves your OCR preferences, endpoint, manually entered API key, model name and image mode in `chrome.storage.local` in your browser. Disabling OCR stops recognition during export and keeps your settings. To remove the key, clear the key field and save your settings.
- `activeTab`, `scripting` and learning platform host permissions let the extension identify the platform, read assignments and embedded question panels, and load resources for export. Access to the configured vision API host is requested as needed.
- `downloads` saves exported files. You control the storage and deletion of downloaded documents.

Contact the developer through [GitHub Issues](https://github.com/kknow12138/CHAOXING_exporter/issues). Remove credentials, personal details and private coursework before posting publicly.
