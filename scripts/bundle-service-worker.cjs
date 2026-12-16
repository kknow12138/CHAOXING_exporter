#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const docxCjsPath = path.join(root, 'node_modules/docx/build/index.cjs');
const visionOcrPath = path.join(root, 'src/vision-ocr.js');
const docxGenPath = path.join(root, 'src/docx-generator.js');
const swPath = path.join(root, 'src/service-worker.js');
const outPath = path.join(root, 'background/service-worker.js');

const docxCjs = fs.readFileSync(docxCjsPath, 'utf8');

const visionOcr = fs.readFileSync(visionOcrPath, 'utf8')
  .replace(/^export\s+(?=(?:const|let|var|async\s+function|function|class)\b)/gm, '');

const docxGen = fs.readFileSync(docxGenPath, 'utf8')
  .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]docx['"];?/m, 'const {$1} = __docx;')
  .replace(/^export\s+default\s+class\s+DocxGenerator/m, 'class DocxGenerator');

const sw = fs.readFileSync(swPath, 'utf8')
  .replace(/^import\s+\{[^}]+\}\s+from\s+['"]\.\/background-deps\.js['"];?/m, '');

const bundle = `/* Bundled Service Worker (docx 8.5.0 + vision-ocr + docx-generator + service-worker) */
(() => {
  'use strict';

  const __docx = (() => {
    const exports = {};
    const module = { exports };
    const require = (id) => {
      throw new Error('Unsupported dynamic require in service worker: ' + id);
    };
${docxCjs}
    return module.exports;
  })();

${visionOcr}

${docxGen}

${sw}
})();
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, bundle, 'utf8');
console.log(`Built ${path.relative(root, outPath)} (${(Buffer.byteLength(bundle) / 1024).toFixed(1)} KB)`);
