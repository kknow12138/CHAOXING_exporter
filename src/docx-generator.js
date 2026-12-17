import { Document, Paragraph, TextRun, AlignmentType, HeadingLevel, Packer, BorderStyle, ImageRun } from 'docx';

const FILL_IN_TYPES = new Set(['填空题', '简答题', '名词解释', '论述题', '主观题', '问答题', '病例分析题', '病例分析']);
const MAX_IMAGE_WIDTH = 520;
const MAX_IMAGE_HEIGHT = 360;
const DEFAULT_DOCX_FONT = {
  ascii: 'Times New Roman',
  hAnsi: 'Times New Roman',
  cs: 'Times New Roman',
  eastAsia: '方正仿宋_GB2312'
};
const hasValue = (value) => value !== undefined && value !== null && value !== '';
const textValue = (value) => Array.isArray(value) ? value.map(textValue).join('、') : String(value ?? '');
const styledRun = (options) => new TextRun({ font: DEFAULT_DOCX_FONT, ...options });
const multilineRuns = (value, style = {}) => {
  const lines = textValue(value).split(/\r?\n/);
  return lines.map((line, index) => styledRun({
    ...style,
    text: line,
    ...(index > 0 ? { break: 1 } : {})
  }));
};

export default class DocxGenerator {
  async generate(data) {
    const { title, questions } = data;
    if (!Array.isArray(questions) || questions.length === 0) {
      throw new Error('没有可导出的题目');
    }

    this._imageCache = new Map();
    await this.prefetchImages(questions);

    const doc = new Document({
      styles: {
        default: {
          document: {
            run: {
              font: DEFAULT_DOCX_FONT
            }
          },
          heading1: {
            run: {
              font: DEFAULT_DOCX_FONT
            }
          }
        }
      },
      sections: [{
        properties: {},
        children: [
          new Paragraph({
            children: [styledRun({ text: textValue(title) || '题目', bold: true })],
            heading: HeadingLevel.HEADING_1,
            alignment: AlignmentType.CENTER,
            spacing: { after: 400 }
          }),
          ...await this.generateQuestions(questions)
        ]
      }]
    });

    return doc;
  }

  async prefetchImages(questions) {
    const urls = [];
    const seen = new Set();
    const collect = (images) => {
      for (const img of images || []) {
        const key = img?.dataUrl || img?.src;
        if (key && !key.startsWith('data:image/') && !seen.has(key)) {
          seen.add(key);
          urls.push(key);
        }
      }
    };
    for (const q of questions || []) {
      collect(q.titleImages);
      for (const opt of q.options || []) collect(opt.images);
      for (const group of q.optionGroups || []) {
        for (const opt of group.options || []) collect(opt.images);
      }
      collect(q.myAnswerImages);
      collect(q.answerImages);
      collect(q.analysisImages);
    }

    let cursor = 0;
    const workers = Math.min(4, urls.length);
    const run = async () => {
      while (cursor < urls.length) {
        const url = urls[cursor++];
        try {
          const data = await this.fetchImageData(url);
          this._imageCache.set(url, data || null);
        } catch (error) {
          this._imageCache.set(url, null);
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, () => run()));
  }

  async generateQuestions(questions) {
    const paragraphs = [];

    for (let index = 0; index < questions.length; index += 1) {
      const q = questions[index];
      const isFillIn = FILL_IN_TYPES.has(q.type);

      if (isFillIn) {
        paragraphs.push(...await this.generateFillInQuestion(q));
      } else {
        paragraphs.push(...await this.generateChoiceQuestion(q));
      }

      // 题目间分隔
      if (index < questions.length - 1) {
        paragraphs.push(new Paragraph({ text: '', spacing: { after: 100 } }));
      }
    }

    return paragraphs;
  }

  // ── 选择/判断题（紧凑格式）──────────────────────────────────────
  async generateChoiceQuestion(q) {
    const paragraphs = [];

    // 题干
    paragraphs.push(
      new Paragraph({
        children: [
          styledRun({ text: `${q.number}. `, bold: true }),
          styledRun({ text: `[${q.type}]  ` }),
          ...multilineRuns(q.title)
        ],
        spacing: { before: 200, after: 100 }
      })
    );
    paragraphs.push(...await this.generateImageParagraphs(q.titleImages, { indent: { left: 400 } }));

    // 选项
    for (const opt of q.options || []) {
      paragraphs.push(
        new Paragraph({
          children: multilineRuns(`   ${opt.label}. ${opt.text}`),
          spacing: { after: 50 },
          indent: { left: 400 }
        })
      );
      paragraphs.push(...await this.generateImageParagraphs(opt.images, { indent: { left: 800 } }));
    }

    // 分页复习题保留每题作答，方便逐题核对。
    const myAns = textValue(q.myAnswer);
    const stdAns = textValue(hasValue(q.correctAnswer) ? q.correctAnswer : q.answer);
    if (myAns && (q.showMyAnswer || myAns !== stdAns)) {
      paragraphs.push(
        new Paragraph({
          children: [
            styledRun({ text: '   我的答案: ', italics: true, color: '444444' }),
            ...multilineRuns(myAns, { italics: true, color: '444444' })
          ],
          spacing: { after: 30 },
          indent: { left: 400 }
        })
      );
    }
    paragraphs.push(...await this.generateImageParagraphs(q.myAnswerImages, { indent: { left: 400 } }));

    // 答案
    if (stdAns) {
      paragraphs.push(
        new Paragraph({
          children: [
            styledRun({ text: '   答案: ', italics: true }),
            ...multilineRuns(stdAns, { italics: true, color: '0070C0' })
          ],
          spacing: { after: 50 },
          indent: { left: 400 }
        })
      );
    }
    paragraphs.push(...await this.generateImageParagraphs(q.answerImages, { indent: { left: 400 } }));

    // 解析
    if (hasValue(q.analysis)) {
      paragraphs.push(
        new Paragraph({
          children: [
            styledRun({ text: '   解析: ', italics: true }),
            ...multilineRuns(q.analysis, { italics: true, color: '888888' })
          ],
          spacing: { after: 100 },
          indent: { left: 400 }
        })
      );
    }
    if (q.showMyAnswer && !hasValue(q.analysis) && q.analysisImages?.length) {
      paragraphs.push(new Paragraph({ children: [styledRun({ text: '   解析:' })], indent: { left: 400 } }));
    }
    paragraphs.push(...await this.generateImageParagraphs(q.analysisImages, { indent: { left: 400 } }));

    return paragraphs;
  }

  // ── 填空/主观题（分章节富文本格式）──────────────────────────────
  async generateFillInQuestion(q) {
    const paragraphs = [];

    // ── 标题行：【第N题】（题型）
    const scoreNote = hasValue(q.score) ? `，得分：${q.score}` : '';
    paragraphs.push(
      new Paragraph({
        children: [
          styledRun({
            text: `【第${q.number}题】（${q.type || '主观题'}${scoreNote}）`,
            bold: true,
            size: 24
          })
        ],
        spacing: { before: 300, after: 120 },
        border: {
          bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CCCCCC' }
        }
      })
    );

    // ── 【题目内容】
    paragraphs.push(this._sectionHeader('【题目内容】'));
    paragraphs.push(
      new Paragraph({
        children: multilineRuns(q.title),
        spacing: { after: 160 },
        indent: { left: 200 }
      })
    );
    paragraphs.push(...await this.generateImageParagraphs(q.titleImages, { indent: { left: 200 } }));

    if (Array.isArray(q.options) && q.options.length > 0) {
      paragraphs.push(this._sectionHeader('【选项】'));
      for (const opt of q.options) {
        paragraphs.push(new Paragraph({
          children: multilineRuns(`${textValue(opt.label)}. ${textValue(opt.text)}`),
          spacing: { after: 40 },
          indent: { left: 500 }
        }));
        paragraphs.push(...await this.generateImageParagraphs(opt.images, { indent: { left: 700 } }));
      }
    }

    if (Array.isArray(q.optionGroups) && q.optionGroups.length > 0) {
      paragraphs.push(this._sectionHeader('【选项】'));
      for (const group of q.optionGroups) {
        paragraphs.push(
          new Paragraph({
            children: [
              styledRun({
                text: `${group.number || ''} 选项`,
                bold: true,
                color: '333333'
              })
            ],
            spacing: { before: 80, after: 50 },
            indent: { left: 200 }
          })
        );

        for (const opt of group.options || []) {
          paragraphs.push(
            new Paragraph({
              children: multilineRuns(`${opt.label}. ${opt.text}`),
              spacing: { after: 40 },
              indent: { left: 500 }
            })
          );
          paragraphs.push(...await this.generateImageParagraphs(opt.images, { indent: { left: 700 } }));
        }
      }
    }

    // ── 【我的答案】（如果有）
    if (hasValue(q.myAnswer) || q.myAnswerImages?.length) {
      const scoreTag = hasValue(q.score) ? `（得分：${q.score}）` : '';
      paragraphs.push(this._sectionHeader(`【我的答案】${scoreTag}`));
      paragraphs.push(
        new Paragraph({
          children: multilineRuns(q.myAnswer, { color: '333333' }),
          spacing: { after: 160 },
          indent: { left: 200 }
        })
      );
    }
    paragraphs.push(...await this.generateImageParagraphs(q.myAnswerImages, { indent: { left: 200 } }));

    // ── 【正确答案】/ 【参考答案】
    const refAnswer = hasValue(q.correctAnswer) ? q.correctAnswer : q.answer;
    if (hasValue(refAnswer) || q.answerImages?.length) {
      paragraphs.push(this._sectionHeader('【正确答案】'));
      paragraphs.push(
        new Paragraph({
          children: multilineRuns(refAnswer, { color: '0070C0' }),
          spacing: { after: 160 },
          indent: { left: 200 }
        })
      );
    }
    paragraphs.push(...await this.generateImageParagraphs(q.answerImages, { indent: { left: 200 } }));

    // ── 【答案解析】
    if (hasValue(q.analysis) || q.analysisImages?.length) {
      paragraphs.push(this._sectionHeader('【答案解析】'));
      paragraphs.push(
        new Paragraph({
          children: multilineRuns(q.analysis, { color: '555555' }),
          spacing: { after: 200 },
          indent: { left: 200 }
        })
      );
    }
    paragraphs.push(...await this.generateImageParagraphs(q.analysisImages, { indent: { left: 200 } }));

    return paragraphs;
  }

  _sectionHeader(text) {
    return new Paragraph({
      children: [styledRun({ text, bold: true, color: '2E74B5' })],
      spacing: { before: 160, after: 80 }
    });
  }

  async toBlob(doc) {
    return await Packer.toBlob(doc);
  }

  async generateImageParagraphs(images, paragraphOptions = {}) {
    const paragraphs = [];
    const imageList = Array.isArray(images) ? images : [];

    for (const image of imageList) {
      const run = await this.createImageRun(image);
      if (run) {
        paragraphs.push(
          new Paragraph({
            children: [run],
            spacing: { before: 80, after: 80 },
            ...paragraphOptions
          })
        );
      } else if (image && image.src) {
        paragraphs.push(
          new Paragraph({
            children: [
              styledRun({ text: `   [图片加载失败] ${image.src}`, color: '888888', italics: true })
            ],
            spacing: { after: 50 },
            ...paragraphOptions
          })
        );
      }
    }

    return paragraphs;
  }

  async createImageRun(image) {
    const source = image?.dataUrl || image?.src;
    if (!image || !source) {
      return null;
    }

    try {
      const data = this._imageCache?.has(source)
        ? this._imageCache.get(source)
        : await this.fetchImageData(source);
      if (!data) {
        return null;
      }

      const size = this.fitImageSize(image.width, image.height);
      return new ImageRun({
        data,
        transformation: size,
        altText: {
          name: image.alt || '题目图片',
          title: image.alt || '题目图片',
          description: image.src || '题目图片'
        }
      });
    } catch (error) {
      console.warn('图片加载失败:', source, error);
      return null;
    }
  }

  async convertUnsupportedImageToPng(buffer, contentType) {
    if (
      !/image\/(webp|svg\+xml)/i.test(contentType || '') ||
      typeof Blob === 'undefined' ||
      typeof createImageBitmap !== 'function' ||
      typeof OffscreenCanvas !== 'function'
    ) {
      return buffer;
    }
    try {
      const bitmap = await createImageBitmap(new Blob([buffer], { type: contentType }));
      const canvas = new OffscreenCanvas(bitmap.width || 1, bitmap.height || 1);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
      return await pngBlob.arrayBuffer();
    } catch (error) {
      return buffer;
    }
  }

  async fetchImageData(src) {
    if (typeof src === 'string' && src.startsWith('data:image/')) {
      return src;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      // 雨课堂公开图片使用跨域通配符，浏览器会拒绝携带凭据的响应。
      const credentials = /^https:\/\/rain-oplat\.xuetangx\.com\//i.test(src) ? 'omit' : 'include';
      const response = await fetch(src, { credentials, signal: controller.signal });
      if (!response.ok) {
        return null;
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType && !contentType.startsWith('image/')) {
        return null;
      }

      const buffer = await response.arrayBuffer();
      return await this.convertUnsupportedImageToPng(buffer, contentType);
    } finally {
      clearTimeout(timeout);
    }
  }

  fitImageSize(width, height) {
    const rawWidth = Number(width) || MAX_IMAGE_WIDTH;
    const rawHeight = Number(height) || Math.round(rawWidth * 0.6);
    const scale = Math.min(1, MAX_IMAGE_WIDTH / rawWidth, MAX_IMAGE_HEIGHT / rawHeight);

    return {
      width: Math.max(40, Math.round(rawWidth * scale)),
      height: Math.max(30, Math.round(rawHeight * scale))
    };
  }
}
