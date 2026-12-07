/**
 * 图片工具箱（Image Toolbox）主脚本
 * 纯原生 JavaScript + Canvas API，所有图片处理均在浏览器本地完成，不上传任何服务器。
 *
 * 模块结构：
 * 1. 通用工具函数（Utils）：文件读取与 ObjectURL 及时释放、Canvas 导出、下载命名、防抖、拖拽绑定等
 * 2. 页签切换管理（initTabs）
 * 3. 五大独立功能模块：
 *    - initCompressTool：图片压缩
 *    - initResizeTool：改尺寸
 *    - initConvertTool：格式互转
 *    - initStitchTool：拼长图
 *    - initWatermarkTool：加水印
 */

'use strict';

/* ==========================================================================
   1. 通用工具函数与配置
   ========================================================================== */

const MAX_CANVAS_SIDE = 14000; // 浏览器 Canvas 安全单边像素上限，防止大图卡死或渲染失败
const activeObjectUrls = new Set(); // 统一追踪存活的 ObjectURL，页面卸载时兜底释放

const Utils = {
  /**
   * 格式化字节数为人类可读字符串
   * @param {number} bytes
   * @returns {string}
   */
  formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '-';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  },

  /**
   * 拆分文件名与扩展名（不含点号）
   * @param {string} filename
   * @returns {{ baseName: string, ext: string }}
   */
  splitFileName(filename) {
    const cleanName = (filename || 'image').trim();
    const dotIndex = cleanName.lastIndexOf('.');
    if (dotIndex <= 0) {
      return { baseName: cleanName || 'image', ext: '' };
    }
    return {
      baseName: cleanName.slice(0, dotIndex),
      ext: cleanName.slice(dotIndex + 1).toLowerCase()
    };
  },

  /**
   * 根据 MIME 类型获取标准文件扩展名
   * @param {string} mime
   * @returns {string}
   */
  mimeToExt(mime) {
    const map = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/bmp': 'bmp'
    };
    return map[mime] || 'png';
  },

  /**
   * 获取适合展示的格式名称
   * @param {File|string} fileOrMime
   * @returns {string}
   */
  getFormatLabel(fileOrMime) {
    const mime = typeof fileOrMime === 'string' ? fileOrMime : (fileOrMime.type || '');
    if (mime === 'image/jpeg') return 'JPG';
    if (mime === 'image/png') return 'PNG';
    if (mime === 'image/webp') return 'WebP';
    if (mime === 'image/gif') return 'GIF';
    if (mime === 'image/bmp') return 'BMP';
    if (typeof fileOrMime !== 'string' && fileOrMime.name) {
      const { ext } = Utils.splitFileName(fileOrMime.name);
      if (ext) return ext.toUpperCase();
    }
    return 'IMAGE';
  },

  /**
   * 获取 Canvas 安全可导出的 MIME 类型（尽量保留原图格式）
   * @param {File} file
   * @returns {string}
   */
  getExportMime(file) {
    const supported = ['image/jpeg', 'image/png', 'image/webp'];
    if (file && supported.includes(file.type)) {
      return file.type;
    }
    return 'image/png';
  },

  /**
   * 创建并追踪 ObjectURL
   * @param {Blob} blob
   * @returns {string}
   */
  createTrackedUrl(blob) {
    const url = URL.createObjectURL(blob);
    activeObjectUrls.add(url);
    return url;
  },

  /**
   * 安全释放已追踪的 ObjectURL
   * @param {string|null} url
   */
  revokeTrackedUrl(url) {
    if (!url) return;
    URL.revokeObjectURL(url);
    activeObjectUrls.delete(url);
  },

  /**
   * 使用 URL.createObjectURL 读取本地图片文件，解码完成后立即 revoke，避免内存泄漏
   * @param {File} file
   * @returns {Promise<{ img: HTMLImageElement, width: number, height: number, file: File }>}
   */
  loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        reject(new Error('请选择有效的图片文件'));
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.decoding = 'async';

      const cleanup = () => {
        URL.revokeObjectURL(objectUrl);
      };

      img.onload = () => {
        cleanup();
        resolve({
          img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          file
        });
      };

      img.onerror = () => {
        cleanup();
        reject(new Error(`无法解析图片：${file.name}`));
      };

      img.src = objectUrl;
    });
  },

  /**
   * 为列表生成轻量缩略图的 ObjectURL（避免直接用原图撑爆内存）
   * @param {HTMLImageElement} img
   * @param {number} maxDim
   * @returns {Promise<string>}
   */
  async createThumbnailUrl(img, maxDim = 96) {
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await Utils.canvasToBlob(canvas, 'image/jpeg', 0.8);
    // 释放临时 Canvas 缓冲区
    canvas.width = 0;
    canvas.height = 0;
    return Utils.createTrackedUrl(blob);
  },

  /**
   * 将 Canvas 异步导出为 Blob（比 toDataURL 更省内存、不易阻塞主线程）
   * @param {HTMLCanvasElement} canvas
   * @param {string} mime
   * @param {number} [quality]
   * @returns {Promise<Blob>}
   */
  canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob(
          (blob) => {
            if (blob) {
              resolve(blob);
            } else {
              reject(new Error('图片导出失败，可能是尺寸过大或浏览器不支持该格式'));
            }
          },
          mime,
          quality
        );
      } catch (err) {
        reject(err);
      }
    });
  },

  /**
   * 等待下一帧，让浏览器有机会先更新“处理中”状态文本，避免大图操作时显得卡死
   * @returns {Promise<void>}
   */
  nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  },

  /**
   * 触发浏览器本地文件下载，并及时释放临时 URL
   * @param {Blob} blob
   * @param {string} filename
   */
  downloadBlob(blob, filename) {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  },

  /**
   * 防抖函数：拖动滑杆或连续输入时减少频繁重绘
   * @param {Function} fn
   * @param {number} delay
   * @returns {Function}
   */
  debounce(fn, delay = 140) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  },

  /**
   * 显示底部轻提示
   */
  showToast: (() => {
    let hideTimer = null;
    return (message) => {
      const toastEl = document.getElementById('toast');
      if (!toastEl) return;
      toastEl.textContent = message;
      toastEl.classList.add('show');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        toastEl.classList.remove('show');
      }, 2600);
    };
  })(),

  /**
   * 为上传区域绑定点击、键盘及拖拽上传事件
   * @param {HTMLElement} dropzoneEl
   * @param {HTMLInputElement} inputEl
   * @param {(files: File[]) => void} onFiles
   * @param {boolean} [multiple=false]
   */
  bindDropzone(dropzoneEl, inputEl, onFiles, multiple = false) {
    const openPicker = () => inputEl.click();

    dropzoneEl.addEventListener('click', openPicker);
    dropzoneEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPicker();
      }
    });

    inputEl.addEventListener('change', () => {
      const files = Array.from(inputEl.files || []);
      inputEl.value = ''; // 允许重复选择同一文件
      if (files.length > 0) {
        onFiles(multiple ? files : [files[0]]);
      }
    });

    const preventDefaults = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };

    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((evt) => {
      dropzoneEl.addEventListener(evt, preventDefaults);
    });

    ['dragenter', 'dragover'].forEach((evt) => {
      dropzoneEl.addEventListener(evt, () => dropzoneEl.classList.add('drag-over'));
    });

    ['dragleave', 'drop'].forEach((evt) => {
      dropzoneEl.addEventListener(evt, () => dropzoneEl.classList.remove('drag-over'));
    });

    dropzoneEl.addEventListener('drop', (e) => {
      const rawFiles = Array.from(e.dataTransfer?.files || []);
      const imageFiles = rawFiles.filter((f) => f.type.startsWith('image/'));
      if (imageFiles.length === 0) {
        Utils.showToast('请拖入有效的图片文件');
        return;
      }
      if (imageFiles.length < rawFiles.length) {
        Utils.showToast('已自动忽略非图片文件');
      }
      onFiles(multiple ? imageFiles : [imageFiles[0]]);
    });
  }
};

/* ==========================================================================
   2. 页签切换逻辑
   ========================================================================== */

function initTabs() {
  const tabButtons = document.querySelectorAll('.tab-btn');
  const panels = document.querySelectorAll('.tool-panel');

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;

      tabButtons.forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', String(isActive));
      });

      panels.forEach((panel) => {
        panel.classList.toggle('active', panel.id === `panel-${target}`);
      });
    });
  });
}

/* ==========================================================================
   3. 功能一：图片压缩
   ========================================================================== */

function initCompressTool() {
  const dropzone = document.getElementById('compress-dropzone');
  const input = document.getElementById('compress-input');
  const workspace = document.getElementById('compress-workspace');
  const qualityInput = document.getElementById('compress-quality');
  const qualityValue = document.getElementById('compress-quality-value');
  const maxSideSelect = document.getElementById('compress-max-side');
  const customSideWrap = document.getElementById('compress-custom-side-wrap');
  const customSideInput = document.getElementById('compress-custom-side');
  const formatSelect = document.getElementById('compress-format');
  const origSizeEl = document.getElementById('compress-orig-size');
  const newSizeEl = document.getElementById('compress-new-size');
  const ratioEl = document.getElementById('compress-ratio');
  const dimEl = document.getElementById('compress-dimensions');
  const previewImg = document.getElementById('compress-preview-img');
  const statusEl = document.getElementById('compress-status');
  const downloadBtn = document.getElementById('compress-download');
  const reuploadBtn = document.getElementById('compress-reupload');

  const state = {
    source: null,
    resultBlob: null,
    resultMime: 'image/jpeg',
    previewUrl: null,
    renderSeq: 0
  };

  /** 获取当前设置的最长边限制（0 表示不限制） */
  function getMaxSide() {
    if (maxSideSelect.value === 'custom') {
      const val = parseInt(customSideInput.value, 10);
      return Number.isFinite(val) && val >= 100 ? Math.min(val, MAX_CANVAS_SIDE) : 0;
    }
    return parseInt(maxSideSelect.value, 10) || 0;
  }

  /** 执行压缩渲染 */
  async function render() {
    if (!state.source) return;
    const seq = ++state.renderSeq;
    statusEl.textContent = '压缩中...';
    downloadBtn.disabled = true;

    await Utils.nextFrame();
    if (seq !== state.renderSeq) return;

    const { img, width, height, file } = state.source;
    const quality = parseInt(qualityInput.value, 10) / 100;
    const maxSide = getMaxSide();
    const mime = formatSelect.value;

    // 按最长边等比缩放（不放大原图）
    let targetW = width;
    let targetH = height;
    const longest = Math.max(width, height);
    if (maxSide > 0 && longest > maxSide) {
      const scale = maxSide / longest;
      targetW = Math.max(1, Math.round(width * scale));
      targetH = Math.max(1, Math.round(height * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // JPG 不支持透明通道，先填充白底
    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    try {
      const blob = await Utils.canvasToBlob(canvas, mime, quality);
      canvas.width = 0;
      canvas.height = 0;
      if (seq !== state.renderSeq) return;

      Utils.revokeTrackedUrl(state.previewUrl);
      state.previewUrl = Utils.createTrackedUrl(blob);
      state.resultBlob = blob;
      state.resultMime = blob.type || mime;

      previewImg.src = state.previewUrl;
      origSizeEl.textContent = Utils.formatBytes(file.size);
      newSizeEl.textContent = Utils.formatBytes(blob.size);

      // 计算压缩率
      const diffRatio = ((file.size - blob.size) / file.size) * 100;
      if (diffRatio >= 0) {
        ratioEl.textContent = `减少 ${diffRatio.toFixed(1)}%`;
      } else {
        ratioEl.textContent = `增大 ${Math.abs(diffRatio).toFixed(1)}%`;
      }

      dimEl.textContent = `尺寸：${width} × ${height} px → ${targetW} × ${targetH} px`;
      statusEl.textContent = '已完成';
      downloadBtn.disabled = false;
    } catch (err) {
      statusEl.textContent = '处理失败';
      Utils.showToast(err.message || '图片压缩失败');
    }
  }

  const debouncedRender = Utils.debounce(render, 120);

  async function handleFiles(files) {
    try {
      state.source = await Utils.loadImageFromFile(files[0]);
      dropzone.classList.add('hidden');
      workspace.classList.remove('hidden');
      render();
    } catch (err) {
      Utils.showToast(err.message);
    }
  }

  Utils.bindDropzone(dropzone, input, handleFiles, false);

  qualityInput.addEventListener('input', () => {
    qualityValue.textContent = `${qualityInput.value}%`;
    debouncedRender();
  });

  maxSideSelect.addEventListener('change', () => {
    customSideWrap.classList.toggle('hidden', maxSideSelect.value !== 'custom');
    render();
  });

  customSideInput.addEventListener('input', debouncedRender);
  formatSelect.addEventListener('change', render);
  reuploadBtn.addEventListener('click', () => input.click());

  downloadBtn.addEventListener('click', () => {
    if (!state.resultBlob || !state.source) return;
    const { baseName } = Utils.splitFileName(state.source.file.name);
    const ext = Utils.mimeToExt(state.resultMime);
    Utils.downloadBlob(state.resultBlob, `compressed-${baseName}.${ext}`);
  });
}

/* ==========================================================================
   4. 功能二：改尺寸
   ========================================================================== */

function initResizeTool() {
  const dropzone = document.getElementById('resize-dropzone');
  const input = document.getElementById('resize-input');
  const workspace = document.getElementById('resize-workspace');
  const modeButtons = document.querySelectorAll('[data-resize-mode]');
  const pixelControls = document.getElementById('resize-pixel-controls');
  const percentControls = document.getElementById('resize-percent-controls');
  const widthInput = document.getElementById('resize-width');
  const heightInput = document.getElementById('resize-height');
  const lockBtn = document.getElementById('resize-lock-btn');
  const lockCheckbox = document.getElementById('resize-lock-aspect');
  const percentInput = document.getElementById('resize-percent');
  const percentValue = document.getElementById('resize-percent-value');
  const presetChips = document.querySelectorAll('#resize-percent-controls .chip-btn');
  const origDimEl = document.getElementById('resize-orig-dim');
  const newDimEl = document.getElementById('resize-new-dim');
  const fileSizeEl = document.getElementById('resize-file-size');
  const previewImg = document.getElementById('resize-preview-img');
  const statusEl = document.getElementById('resize-status');
  const downloadBtn = document.getElementById('resize-download');
  const reuploadBtn = document.getElementById('resize-reupload');

  const state = {
    source: null,
    mode: 'pixel',
    lockAspect: true,
    resultBlob: null,
    resultMime: 'image/png',
    previewUrl: null,
    renderSeq: 0
  };

  function setLockAspect(locked) {
    state.lockAspect = locked;
    lockCheckbox.checked = locked;
    lockBtn.classList.toggle('active', locked);
    lockBtn.setAttribute('aria-pressed', String(locked));

    // 重新锁定宽高比时，以当前宽度为基准同步高度
    if (locked && state.source) {
      const w = clampDim(parseInt(widthInput.value, 10) || state.source.width);
      const h = clampDim(Math.round((w * state.source.height) / state.source.width));
      widthInput.value = w;
      heightInput.value = h;
      debouncedRender();
    }
  }

  function clampDim(val) {
    if (!Number.isFinite(val) || val < 1) return 1;
    return Math.min(val, MAX_CANVAS_SIDE);
  }

  async function render() {
    if (!state.source) return;
    const seq = ++state.renderSeq;
    statusEl.textContent = '缩放中...';
    downloadBtn.disabled = true;

    await Utils.nextFrame();
    if (seq !== state.renderSeq) return;

    const { img, width, height, file } = state.source;
    const targetW = clampDim(parseInt(widthInput.value, 10) || width);
    const targetH = clampDim(parseInt(heightInput.value, 10) || height);
    const mime = Utils.getExportMime(file);

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    try {
      const quality = mime === 'image/png' ? undefined : 0.92;
      const blob = await Utils.canvasToBlob(canvas, mime, quality);
      canvas.width = 0;
      canvas.height = 0;
      if (seq !== state.renderSeq) return;

      Utils.revokeTrackedUrl(state.previewUrl);
      state.previewUrl = Utils.createTrackedUrl(blob);
      state.resultBlob = blob;
      state.resultMime = blob.type || mime;

      previewImg.src = state.previewUrl;
      origDimEl.textContent = `${width} × ${height}`;
      newDimEl.textContent = `${targetW} × ${targetH}`;
      fileSizeEl.textContent = `输出格式：${Utils.getFormatLabel(state.resultMime)} · 预计大小：${Utils.formatBytes(blob.size)}`;
      statusEl.textContent = '已完成';
      downloadBtn.disabled = false;
    } catch (err) {
      statusEl.textContent = '处理失败';
      Utils.showToast(err.message || '调整尺寸失败');
    }
  }

  const debouncedRender = Utils.debounce(render, 150);

  function applyPercent(pct) {
    if (!state.source) return;
    const ratio = pct / 100;
    widthInput.value = clampDim(Math.round(state.source.width * ratio));
    heightInput.value = clampDim(Math.round(state.source.height * ratio));
    percentInput.value = pct;
    percentValue.textContent = `${pct}%`;
    debouncedRender();
  }

  async function handleFiles(files) {
    try {
      state.source = await Utils.loadImageFromFile(files[0]);
      widthInput.value = state.source.width;
      heightInput.value = state.source.height;
      percentInput.value = 100;
      percentValue.textContent = '100%';
      dropzone.classList.add('hidden');
      workspace.classList.remove('hidden');
      render();
    } catch (err) {
      Utils.showToast(err.message);
    }
  }

  Utils.bindDropzone(dropzone, input, handleFiles, false);

  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.resizeMode;
      modeButtons.forEach((b) => b.classList.toggle('active', b === btn));
      pixelControls.classList.toggle('hidden', state.mode !== 'pixel');
      percentControls.classList.toggle('hidden', state.mode !== 'percent');
      if (state.mode === 'percent' && state.source) {
        applyPercent(parseInt(percentInput.value, 10) || 100);
      }
    });
  });

  widthInput.addEventListener('input', () => {
    if (!state.source) return;
    const w = parseInt(widthInput.value, 10);
    if (!Number.isFinite(w) || w <= 0) return;
    if (state.lockAspect) {
      heightInput.value = clampDim(Math.round((w * state.source.height) / state.source.width));
    }
    debouncedRender();
  });

  heightInput.addEventListener('input', () => {
    if (!state.source) return;
    const h = parseInt(heightInput.value, 10);
    if (!Number.isFinite(h) || h <= 0) return;
    if (state.lockAspect) {
      widthInput.value = clampDim(Math.round((h * state.source.width) / state.source.height));
    }
    debouncedRender();
  });

  lockBtn.addEventListener('click', () => setLockAspect(!state.lockAspect));
  lockCheckbox.addEventListener('change', () => setLockAspect(lockCheckbox.checked));

  percentInput.addEventListener('input', () => {
    applyPercent(parseInt(percentInput.value, 10) || 100);
  });

  presetChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      applyPercent(parseInt(chip.dataset.percent, 10));
    });
  });

  reuploadBtn.addEventListener('click', () => input.click());

  downloadBtn.addEventListener('click', () => {
    if (!state.resultBlob || !state.source) return;
    const { baseName } = Utils.splitFileName(state.source.file.name);
    const ext = Utils.mimeToExt(state.resultMime);
    Utils.downloadBlob(state.resultBlob, `resized-${baseName}.${ext}`);
  });
}

/* ==========================================================================
   5. 功能三：格式互转
   ========================================================================== */

function initConvertTool() {
  const dropzone = document.getElementById('convert-dropzone');
  const input = document.getElementById('convert-input');
  const workspace = document.getElementById('convert-workspace');
  const formatButtons = document.querySelectorAll('[data-convert-format]');
  const qualityGroup = document.getElementById('convert-quality-group');
  const qualityInput = document.getElementById('convert-quality');
  const qualityValue = document.getElementById('convert-quality-value');
  const bgGroup = document.getElementById('convert-bg-group');
  const bgColorInput = document.getElementById('convert-bg-color');
  const bgHexEl = document.getElementById('convert-bg-hex');
  const origInfoEl = document.getElementById('convert-orig-info');
  const newInfoEl = document.getElementById('convert-new-info');
  const previewImg = document.getElementById('convert-preview-img');
  const statusEl = document.getElementById('convert-status');
  const downloadBtn = document.getElementById('convert-download');
  const reuploadBtn = document.getElementById('convert-reupload');

  const state = {
    source: null,
    targetFormat: 'image/jpeg',
    resultBlob: null,
    resultMime: 'image/jpeg',
    previewUrl: null,
    renderSeq: 0
  };

  /** 根据目标格式显隐质量滑杆和背景色选项 */
  function updateControlVisibility() {
    const isPng = state.targetFormat === 'image/png';
    const isJpeg = state.targetFormat === 'image/jpeg';
    qualityGroup.classList.toggle('hidden', isPng);
    bgGroup.classList.toggle('hidden', !isJpeg);
  }

  async function render() {
    if (!state.source) return;
    const seq = ++state.renderSeq;
    statusEl.textContent = '转换中...';
    downloadBtn.disabled = true;

    await Utils.nextFrame();
    if (seq !== state.renderSeq) return;

    const { img, width, height, file } = state.source;
    const mime = state.targetFormat;
    const quality = mime === 'image/png' ? undefined : parseInt(qualityInput.value, 10) / 100;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    // 转 JPG 时先填充背景色，防止透明 PNG 变黑底
    if (mime === 'image/jpeg') {
      ctx.fillStyle = bgColorInput.value || '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);

    try {
      const blob = await Utils.canvasToBlob(canvas, mime, quality);
      canvas.width = 0;
      canvas.height = 0;
      if (seq !== state.renderSeq) return;

      if (mime === 'image/webp' && blob.type !== 'image/webp') {
        Utils.showToast('当前浏览器不支持导出 WebP，已回退为默认格式');
      }

      Utils.revokeTrackedUrl(state.previewUrl);
      state.previewUrl = Utils.createTrackedUrl(blob);
      state.resultBlob = blob;
      state.resultMime = blob.type || mime;

      previewImg.src = state.previewUrl;
      origInfoEl.textContent = `${Utils.getFormatLabel(file)} · ${Utils.formatBytes(file.size)}`;
      newInfoEl.textContent = `${Utils.getFormatLabel(state.resultMime)} · ${Utils.formatBytes(blob.size)}`;
      statusEl.textContent = '已完成';
      downloadBtn.disabled = false;
    } catch (err) {
      statusEl.textContent = '转换失败';
      Utils.showToast(err.message || '格式转换失败');
    }
  }

  const debouncedRender = Utils.debounce(render, 120);

  async function handleFiles(files) {
    try {
      state.source = await Utils.loadImageFromFile(files[0]);
      // 如果原图已经是当前选中的目标格式，贴心地自动切换到另一种常见格式
      if (state.source.file.type === state.targetFormat) {
        const nextFormat = state.targetFormat === 'image/jpeg' ? 'image/png' : 'image/jpeg';
        state.targetFormat = nextFormat;
        formatButtons.forEach((b) => {
          b.classList.toggle('active', b.dataset.convertFormat === nextFormat);
        });
        updateControlVisibility();
      }
      dropzone.classList.add('hidden');
      workspace.classList.remove('hidden');
      render();
    } catch (err) {
      Utils.showToast(err.message);
    }
  }

  Utils.bindDropzone(dropzone, input, handleFiles, false);

  formatButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.targetFormat = btn.dataset.convertFormat;
      formatButtons.forEach((b) => b.classList.toggle('active', b === btn));
      updateControlVisibility();
      render();
    });
  });

  qualityInput.addEventListener('input', () => {
    qualityValue.textContent = `${qualityInput.value}%`;
    debouncedRender();
  });

  bgColorInput.addEventListener('input', () => {
    bgHexEl.textContent = bgColorInput.value;
    debouncedRender();
  });

  reuploadBtn.addEventListener('click', () => input.click());

  downloadBtn.addEventListener('click', () => {
    if (!state.resultBlob || !state.source) return;
    const { baseName } = Utils.splitFileName(state.source.file.name);
    const ext = Utils.mimeToExt(state.resultMime);
    Utils.downloadBlob(state.resultBlob, `converted-${baseName}.${ext}`);
  });

  updateControlVisibility();
}

/* ==========================================================================
   6. 功能四：拼长图
   ========================================================================== */

function initStitchTool() {
  const dropzone = document.getElementById('stitch-dropzone');
  const input = document.getElementById('stitch-input');
  const workspace = document.getElementById('stitch-workspace');
  const dirButtons = document.querySelectorAll('[data-stitch-dir]');
  const fitSelect = document.getElementById('stitch-fit');
  const gapInput = document.getElementById('stitch-gap');
  const gapValue = document.getElementById('stitch-gap-value');
  const bgInput = document.getElementById('stitch-bg');
  const bgHexEl = document.getElementById('stitch-bg-hex');
  const countEl = document.getElementById('stitch-count');
  const listEl = document.getElementById('stitch-list');
  const addMoreBtn = document.getElementById('stitch-add-more');
  const clearBtn = document.getElementById('stitch-clear');
  const metaEl = document.getElementById('stitch-meta');
  const previewImg = document.getElementById('stitch-preview-img');
  const statusEl = document.getElementById('stitch-status');
  const downloadBtn = document.getElementById('stitch-download');

  let itemIdSeed = 1;
  const state = {
    items: [], // { id, img, width, height, file, thumbUrl }
    direction: 'vertical',
    resultBlob: null,
    previewUrl: null,
    renderSeq: 0
  };

  /** 渲染待拼接图片列表 */
  function renderList() {
    countEl.textContent = String(state.items.length);
    listEl.innerHTML = '';

    state.items.forEach((item, index) => {
      const li = document.createElement('li');
      li.className = 'stitch-item';

      const thumb = document.createElement('img');
      thumb.className = 'stitch-thumb';
      thumb.src = item.thumbUrl;
      thumb.alt = item.file.name;

      const info = document.createElement('div');
      info.className = 'stitch-item-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'stitch-item-name';
      nameEl.textContent = `${index + 1}. ${item.file.name}`;
      nameEl.title = item.file.name;

      const dimEl = document.createElement('div');
      dimEl.className = 'stitch-item-dim';
      dimEl.textContent = `${item.width} × ${item.height} px`;

      info.appendChild(nameEl);
      info.appendChild(dimEl);

      const actions = document.createElement('div');
      actions.className = 'stitch-item-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'icon-btn';
      upBtn.title = '上移';
      upBtn.textContent = '↑';
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', () => moveItem(index, -1));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'icon-btn';
      downBtn.title = '下移';
      downBtn.textContent = '↓';
      downBtn.disabled = index === state.items.length - 1;
      downBtn.addEventListener('click', () => moveItem(index, 1));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn danger';
      delBtn.title = '删除';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => removeItem(index));

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(delBtn);

      li.appendChild(thumb);
      li.appendChild(info);
      li.appendChild(actions);
      listEl.appendChild(li);
    });
  }

  function moveItem(index, delta) {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= state.items.length) return;
    const [moved] = state.items.splice(index, 1);
    state.items.splice(targetIndex, 0, moved);
    renderList();
    renderCanvas();
  }

  function removeItem(index) {
    const [removed] = state.items.splice(index, 1);
    if (removed) {
      Utils.revokeTrackedUrl(removed.thumbUrl);
    }
    if (state.items.length === 0) {
      resetWorkspace();
    } else {
      renderList();
      renderCanvas();
    }
  }

  function resetWorkspace() {
    state.items.forEach((item) => Utils.revokeTrackedUrl(item.thumbUrl));
    state.items = [];
    Utils.revokeTrackedUrl(state.previewUrl);
    state.previewUrl = null;
    state.resultBlob = null;
    previewImg.removeAttribute('src');
    metaEl.textContent = '';
    downloadBtn.disabled = true;
    renderList();
    workspace.classList.add('hidden');
    dropzone.classList.remove('hidden');
  }

  /** 计算布局并在 Canvas 上拼接多张图片 */
  async function renderCanvas() {
    if (state.items.length === 0) return;
    const seq = ++state.renderSeq;
    statusEl.textContent = '拼接中...';
    downloadBtn.disabled = true;

    await Utils.nextFrame();
    if (seq !== state.renderSeq) return;

    const gap = parseInt(gapInput.value, 10) || 0;
    const isVertical = state.direction === 'vertical';
    const fitMode = fitSelect.value;

    // 1. 计算每张图在拼接后的目标宽高
    let drawRects = [];
    let totalW = 0;
    let totalH = 0;

    if (isVertical) {
      const refWidth = Math.max(...state.items.map((it) => it.width));
      drawRects = state.items.map((it) => {
        if (fitMode === 'fit') {
          const w = refWidth;
          const h = Math.max(1, Math.round((it.height * refWidth) / it.width));
          return { item: it, w, h };
        }
        return { item: it, w: it.width, h: it.height };
      });
      totalW = refWidth;
      totalH = drawRects.reduce((sum, r) => sum + r.h, 0) + gap * Math.max(0, drawRects.length - 1);
    } else {
      const refHeight = Math.max(...state.items.map((it) => it.height));
      drawRects = state.items.map((it) => {
        if (fitMode === 'fit') {
          const h = refHeight;
          const w = Math.max(1, Math.round((it.width * refHeight) / it.height));
          return { item: it, w, h };
        }
        return { item: it, w: it.width, h: it.height };
      });
      totalH = refHeight;
      totalW = drawRects.reduce((sum, r) => sum + r.w, 0) + gap * Math.max(0, drawRects.length - 1);
    }

    // 2. 若总尺寸超出 Canvas 安全上限，自动等比缩放到安全范围，防止页面崩溃
    let safetyScale = 1;
    const maxEdge = Math.max(totalW, totalH);
    if (maxEdge > MAX_CANVAS_SIDE) {
      safetyScale = MAX_CANVAS_SIDE / maxEdge;
    }

    const finalW = Math.max(1, Math.round(totalW * safetyScale));
    const finalH = Math.max(1, Math.round(totalH * safetyScale));
    const scaledGap = Math.round(gap * safetyScale);

    const canvas = document.createElement('canvas');
    canvas.width = finalW;
    canvas.height = finalH;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.fillStyle = bgInput.value || '#ffffff';
    ctx.fillRect(0, 0, finalW, finalH);

    // 3. 按顺序绘制每一张图
    let offset = 0;
    drawRects.forEach((rect) => {
      const w = Math.max(1, Math.round(rect.w * safetyScale));
      const h = Math.max(1, Math.round(rect.h * safetyScale));
      if (isVertical) {
        const x = Math.round((finalW - w) / 2);
        ctx.drawImage(rect.item.img, x, offset, w, h);
        offset += h + scaledGap;
      } else {
        const y = Math.round((finalH - h) / 2);
        ctx.drawImage(rect.item.img, offset, y, w, h);
        offset += w + scaledGap;
      }
    });

    try {
      const blob = await Utils.canvasToBlob(canvas, 'image/png');
      canvas.width = 0;
      canvas.height = 0;
      if (seq !== state.renderSeq) return;

      Utils.revokeTrackedUrl(state.previewUrl);
      state.previewUrl = Utils.createTrackedUrl(blob);
      state.resultBlob = blob;

      previewImg.src = state.previewUrl;
      const scaleTip = safetyScale < 1 ? '（超出浏览器画布上限，已自动等比缩放）' : '';
      metaEl.textContent = `拼图尺寸：${finalW} × ${finalH} px · 大小：${Utils.formatBytes(blob.size)}${scaleTip}`;
      statusEl.textContent = '已完成';
      downloadBtn.disabled = false;
    } catch (err) {
      statusEl.textContent = '拼接失败';
      Utils.showToast(err.message || '拼图导出失败');
    }
  }

  const debouncedRender = Utils.debounce(renderCanvas, 140);

  async function handleFiles(files) {
    let addedCount = 0;
    for (const file of files) {
      try {
        const loaded = await Utils.loadImageFromFile(file);
        const thumbUrl = await Utils.createThumbnailUrl(loaded.img);
        state.items.push({
          id: itemIdSeed++,
          ...loaded,
          thumbUrl
        });
        addedCount++;
      } catch (err) {
        Utils.showToast(err.message);
      }
    }

    if (addedCount > 0) {
      dropzone.classList.add('hidden');
      workspace.classList.remove('hidden');
      renderList();
      renderCanvas();
    }
  }

  Utils.bindDropzone(dropzone, input, handleFiles, true);

  dirButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.direction = btn.dataset.stitchDir;
      dirButtons.forEach((b) => b.classList.toggle('active', b === btn));
      renderCanvas();
    });
  });

  fitSelect.addEventListener('change', renderCanvas);

  gapInput.addEventListener('input', () => {
    gapValue.textContent = `${gapInput.value} px`;
    debouncedRender();
  });

  bgInput.addEventListener('input', () => {
    bgHexEl.textContent = bgInput.value;
    debouncedRender();
  });

  addMoreBtn.addEventListener('click', () => input.click());
  clearBtn.addEventListener('click', resetWorkspace);

  downloadBtn.addEventListener('click', () => {
    if (!state.resultBlob || state.items.length === 0) return;
    const { baseName } = Utils.splitFileName(state.items[0].file.name);
    const dirLabel = state.direction === 'vertical' ? 'vertical' : 'horizontal';
    Utils.downloadBlob(state.resultBlob, `stitched-${dirLabel}-${baseName}.png`);
  });
}

/* ==========================================================================
   7. 功能五：加水印
   ========================================================================== */

function initWatermarkTool() {
  const dropzone = document.getElementById('watermark-dropzone');
  const input = document.getElementById('watermark-input');
  const workspace = document.getElementById('watermark-workspace');
  const textInput = document.getElementById('wm-text');
  const sizeInput = document.getElementById('wm-size');
  const sizeValue = document.getElementById('wm-size-value');
  const opacityInput = document.getElementById('wm-opacity');
  const opacityValue = document.getElementById('wm-opacity-value');
  const colorInput = document.getElementById('wm-color');
  const colorHexEl = document.getElementById('wm-color-hex');
  const swatches = document.querySelectorAll('[data-wm-color]');
  const posButtons = document.querySelectorAll('[data-wm-pos]');
  const metaEl = document.getElementById('wm-meta');
  const previewImg = document.getElementById('watermark-preview-img');
  const statusEl = document.getElementById('watermark-status');
  const downloadBtn = document.getElementById('watermark-download');
  const reuploadBtn = document.getElementById('watermark-reupload');

  const state = {
    source: null,
    position: 'bottom-right',
    resultBlob: null,
    resultMime: 'image/png',
    previewUrl: null,
    renderSeq: 0
  };

  /** 在画布上绘制九宫格单点水印或全图斜向平铺水印 */
  function drawWatermark(ctx, width, height) {
    const text = textInput.value.trim();
    if (!text) return;

    const fontSize = parseInt(sizeInput.value, 10) || 36;
    const opacity = (parseInt(opacityInput.value, 10) || 45) / 100;
    const color = colorInput.value || '#ffffff';

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;

    if (state.position === 'tile') {
      // 全图斜向平铺模式（-30°）
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const metrics = ctx.measureText(text);
      const stepX = Math.max(metrics.width + fontSize * 2.4, fontSize * 5);
      const stepY = Math.max(fontSize * 3.4, 90);
      const diag = Math.hypot(width, height);

      ctx.translate(width / 2, height / 2);
      ctx.rotate(-Math.PI / 6);

      for (let y = -diag; y <= diag; y += stepY) {
        const rowShift = Math.abs(Math.round(y / stepY)) % 2 === 1 ? stepX / 2 : 0;
        for (let x = -diag; x <= diag; x += stepX) {
          ctx.fillText(text, x + rowShift, y);
        }
      }
    } else {
      // 九宫格定位模式
      const pad = Math.max(16, Math.round(Math.min(width, height) * 0.035));
      const [vPos, hPos] = state.position === 'center'
        ? ['middle', 'center']
        : state.position.split('-');

      let x = width / 2;
      if (hPos === 'left') {
        ctx.textAlign = 'left';
        x = pad;
      } else if (hPos === 'right') {
        ctx.textAlign = 'right';
        x = width - pad;
      } else {
        ctx.textAlign = 'center';
        x = width / 2;
      }

      let y = height / 2;
      if (vPos === 'top') {
        ctx.textBaseline = 'top';
        y = pad;
      } else if (vPos === 'bottom') {
        ctx.textBaseline = 'bottom';
        y = height - pad;
      } else {
        ctx.textBaseline = 'middle';
        y = height / 2;
      }

      ctx.fillText(text, x, y);
    }

    ctx.restore();
  }

  async function render() {
    if (!state.source) return;
    const seq = ++state.renderSeq;
    statusEl.textContent = '生成中...';
    downloadBtn.disabled = true;

    await Utils.nextFrame();
    if (seq !== state.renderSeq) return;

    const { img, width, height, file } = state.source;
    const mime = Utils.getExportMime(file);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    if (mime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);
    drawWatermark(ctx, width, height);

    try {
      const quality = mime === 'image/png' ? undefined : 0.92;
      const blob = await Utils.canvasToBlob(canvas, mime, quality);
      canvas.width = 0;
      canvas.height = 0;
      if (seq !== state.renderSeq) return;

      Utils.revokeTrackedUrl(state.previewUrl);
      state.previewUrl = Utils.createTrackedUrl(blob);
      state.resultBlob = blob;
      state.resultMime = blob.type || mime;

      previewImg.src = state.previewUrl;
      metaEl.textContent = `尺寸：${width} × ${height} px · 预计大小：${Utils.formatBytes(blob.size)}`;
      statusEl.textContent = '已完成';
      downloadBtn.disabled = false;
    } catch (err) {
      statusEl.textContent = '生成失败';
      Utils.showToast(err.message || '添加水印失败');
    }
  }

  const debouncedRender = Utils.debounce(render, 100);

  async function handleFiles(files) {
    try {
      state.source = await Utils.loadImageFromFile(files[0]);
      // 根据图片分辨率自动推荐一个合适的初始字号，用户仍可自由拖动调节
      const suggestedSize = Math.min(120, Math.max(18, Math.round(Math.min(state.source.width, state.source.height) * 0.045 / 2) * 2));
      sizeInput.value = suggestedSize;
      sizeValue.textContent = `${suggestedSize} px`;

      dropzone.classList.add('hidden');
      workspace.classList.remove('hidden');
      render();
    } catch (err) {
      Utils.showToast(err.message);
    }
  }

  Utils.bindDropzone(dropzone, input, handleFiles, false);

  textInput.addEventListener('input', debouncedRender);

  sizeInput.addEventListener('input', () => {
    sizeValue.textContent = `${sizeInput.value} px`;
    debouncedRender();
  });

  opacityInput.addEventListener('input', () => {
    opacityValue.textContent = `${opacityInput.value}%`;
    debouncedRender();
  });

  colorInput.addEventListener('input', () => {
    colorHexEl.textContent = colorInput.value;
    debouncedRender();
  });

  swatches.forEach((swatch) => {
    swatch.addEventListener('click', () => {
      const hex = swatch.dataset.wmColor;
      colorInput.value = hex;
      colorHexEl.textContent = hex;
      render();
    });
  });

  posButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.position = btn.dataset.wmPos;
      posButtons.forEach((b) => b.classList.toggle('active', b === btn));
      render();
    });
  });

  reuploadBtn.addEventListener('click', () => input.click());

  downloadBtn.addEventListener('click', () => {
    if (!state.resultBlob || !state.source) return;
    const { baseName } = Utils.splitFileName(state.source.file.name);
    const ext = Utils.mimeToExt(state.resultMime);
    Utils.downloadBlob(state.resultBlob, `watermarked-${baseName}.${ext}`);
  });
}

/* ==========================================================================
   8. 应用入口与资源清理
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initCompressTool();
  initResizeTool();
  initConvertTool();
  initStitchTool();
  initWatermarkTool();
});

// 页面关闭时释放所有尚未回收的 ObjectURL
window.addEventListener('beforeunload', () => {
  activeObjectUrls.forEach((url) => URL.revokeObjectURL(url));
  activeObjectUrls.clear();
});
