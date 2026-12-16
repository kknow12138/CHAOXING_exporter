#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

// 1. Rebuild service worker bundle first so dist zip always contains latest code
require('./bundle-service-worker.cjs');

const manifestPath = path.join(root, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const version = manifest.version;

if (!version) {
  throw new Error('manifest.json 缺少 version 字段');
}

// 2. Store compliance sanity checks
if (!manifest.icons || !manifest.icons['128']) {
  throw new Error('商店上架要求 manifest.json 必须声明顶层 icons.128');
}
for (const entry of manifest.web_accessible_resources || []) {
  if ((entry.matches || []).includes('<all_urls>')) {
    throw new Error('web_accessible_resources 不应包含 <all_urls>，请限定为目标平台域名');
  }
}

const runtimeFiles = [
  'manifest.json',
  'background/service-worker.js',
  'content/content.js',
  'content/parser.js',
  'lib/typr.js',
  'lib/font-decrypt.js',
  'lib/yuketang-font-map.json',
  'lib/yuketang-glyph-hash-map.json',
  'popup/popup.html',
  'popup/popup.css',
  'popup/popup.js',
  'assets/icon16.png',
  'assets/icon48.png',
  'assets/icon128.png'
];

for (const rel of runtimeFiles) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    throw new Error(`打包缺少必要运行文件: ${rel}`);
  }
}

const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const outZip = path.join(distDir, `chaoxing-exporter-v${version}-store.zip`);
if (fs.existsSync(outZip)) {
  fs.unlinkSync(outZip);
}

execFileSync('zip', ['-X', '-q', outZip, ...runtimeFiles], { cwd: root });

const sizeKb = (fs.statSync(outZip).size / 1024).toFixed(1);
console.log(`Packaged store ZIP: ${path.relative(root, outZip)} (${sizeKb} KB, ${runtimeFiles.length} files)`);
