/**
 * StampMaster Pro - 在线文档盖章引擎
 */

// --- IndexedDB 持久化 ---
const DB_NAME = 'StampMasterDB';
const STORE_HANDLES = 'handles';
const STORE_CUSTOM_SEALS = 'customSeals';

function openDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 2); // v2: 新增 customSeals store
        req.onupgradeneeded = (e) => {
            const db = req.result;
            if (e.oldVersion < 1) db.createObjectStore(STORE_HANDLES);
            if (e.oldVersion < 2) db.createObjectStore(STORE_CUSTOM_SEALS, { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function saveDirHandle(handle) {
    const db = await openDB();
    const tx = db.transaction(STORE_HANDLES, 'readwrite');
    tx.objectStore(STORE_HANDLES).put(handle, 'rootDir');
}

async function getSavedDirHandle() {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const tx = db.transaction(STORE_HANDLES, 'readonly');
            const req = tx.objectStore(STORE_HANDLES).get('rootDir');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        });
    } catch (e) {
        return null;
    }
}

// —— 自制印章（参数快照）CRUD ——
async function saveCustomSeal(seal) {
    const db = await openDB();
    const tx = db.transaction(STORE_CUSTOM_SEALS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_SEALS).put(seal);
}
async function getAllCustomSeals() {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const tx = db.transaction(STORE_CUSTOM_SEALS, 'readonly');
            const req = tx.objectStore(STORE_CUSTOM_SEALS).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => resolve([]);
        });
    } catch (e) { return []; }
}
async function deleteCustomSeal(id) {
    const db = await openDB();
    const tx = db.transaction(STORE_CUSTOM_SEALS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_SEALS).delete(id);
}

// 统一 Mouse / Touch 触摸坐标
function getEventCoords(e) {
    if (e.touches && e.touches.length > 0) {
        return { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY };
    }
    return { clientX: e.clientX, clientY: e.clientY };
}

// 显示 Toast 顶部通知
function showToast(message) {
    const toast = document.getElementById('toast-message');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => {
        toast.classList.remove('show');
    }, 2500);
}

// 颜色叠加离屏 Canvas 发生器
function createColorOverlayCanvas(imgObj, color) {
    const off = document.createElement('canvas');
    off.width = imgObj.naturalWidth || imgObj.width;
    off.height = imgObj.naturalHeight || imgObj.height;
    const offCtx = off.getContext('2d');

    // 绘制原印章透明轮廓
    offCtx.drawImage(imgObj, 0, 0);

    // 锁定 alpha 通道染色
    offCtx.globalCompositeOperation = 'source-in';
    offCtx.fillStyle = color;
    offCtx.fillRect(0, 0, off.width, off.height);

    return off;
}

// 获取滤镜在 Canvas 导出时所用的滤镜表达式
function getCanvasFilterString(filterType) {
    switch (filterType) {
        case 'grayscale':
            return 'grayscale(100%) contrast(120%)';
        case 'aging':
            return 'contrast(130%) brightness(85%) sepia(25%)';
        case 'vintage-warm':
            return 'sepia(45%) saturate(140%) contrast(105%)';
        case 'high-contrast':
            return 'contrast(180%) saturate(120%)';
        default:
            return 'none';
    }
}

// --- 夜间模式切换 ---
const THEME_STORAGE_KEY = 'stampmaster-theme';
const ONBOARD_STORAGE_KEY = 'stampmaster-onboard';

function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function updateThemeButtonIcon() {
    const isDark = currentTheme() === 'dark';
    if (!dom.btnToggleTheme) return;
    dom.btnToggleTheme.innerHTML = isDark ? '<i class="fa-solid fa-sun"></i>' : '<i class="fa-solid fa-moon"></i>';
    dom.btnToggleTheme.title = isDark ? '切换到日间模式' : '切换到夜间模式';
}

function toggleTheme() {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch (e) {}
    updateThemeButtonIcon();
    showToast(next === 'dark' ? '已开启夜间模式 🌙' : '已切换为日间模式 ☀️');
}

// --- 开屏使用说明弹窗 ---
function shouldShowOnboard() {
    try { return localStorage.getItem(ONBOARD_STORAGE_KEY) !== '1'; } catch (e) { return true; }
}

function showOnboard() {
    dom.onboardOverlay.classList.add('show');
}

function hideOnboard() {
    dom.onboardOverlay.classList.remove('show');
}

// --- 全局状态 ---
function createEmptyDoc() {
    return {
        file: null,
        type: null,
        pdfDoc: null,
        currentPage: 1,
        totalPages: 1,
        originalWidth: 0,
        originalHeight: 0,
        rotation: 0,          // 文档旋转角度（0 / 90 / 180 / 270）
        imageObj: null,       // 缓存已解码的图片对象，避免旋转时反复解码
        imageFile: null,      // 图片缓存对应的 File 引用
        imageObjectUrl: null, // 用于释放 object URL
        placedStamps: {},     // 该文档各页面的印章
        pageDims: {},         // 各页面尺寸缓存
        name: '',
        loaded: false
    };
}

const state = {
    zoom: 1.0,
    panX: 0,
    panY: 0,
    isPanning: false,
    startPanX: 0,
    startPanY: 0,

    // 多文件支持
    docs: [],
    activeDocIndex: 0,
    sealMode: 'single',       // single | sequence | batch

    doc: createEmptyDoc(),

    stampLibrary: [],
    openFolders: new Set(),
    placedStamps: {},
    selectedStampId: null,
    nextStampId: 1,
    selectedExportFormat: 'pdf'
};

// 当前文档的印章对象引用（与 state.doc.placedStamps 保持同步）
state.placedStamps = state.doc.placedStamps;

// 多文件导出结果状态
const resultsState = {
    items: [],
    format: 'pdf',
    generating: false,
    preview: { index: -1, pageNum: 1 }
};

// 触摸双指捏合缩放状态追踪
const touchZoomState = {
    isPinching: false,
    initialDist: 0,
    initialZoom: 1.0
};

// --- DOM 节点 ---
const dom = {
    viewport: document.getElementById('viewport'),
    canvasStage: document.getElementById('canvas-stage'),
    docCanvas: document.getElementById('doc-canvas'),
    stampLayer: document.getElementById('stamp-layer'),
    dropZone: document.getElementById('drop-zone-overlay'),
    btnTriggerDropZone: document.getElementById('btn-trigger-drop-zone'),
    dirStatus: document.getElementById('dir-status'),
    
    // 弹窗与控制
    sidebarLeft: document.getElementById('sidebar-left'),
    sidebarRight: document.getElementById('sidebar-right'),
    modalBackdrop: document.getElementById('modal-backdrop'),
    btnToggleLeftSidebar: document.getElementById('btn-toggle-left-sidebar'),
    btnToggleRightSidebar: document.getElementById('btn-toggle-right-sidebar'),

    // 导出弹窗与自定义文件名
    modalExportFormat: document.getElementById('modal-export-format'),
    btnOpenExportModal: document.getElementById('btn-open-export-modal'),
    btnConfirmExport: document.getElementById('btn-confirm-export'),
    inputCustomFilename: document.getElementById('input-custom-filename'),

    // 多文件盖章控制
    multiModeBar: document.getElementById('multi-mode-bar'),
    multiDocIndicator: document.getElementById('multi-doc-indicator'),
    btnDocPrev: document.getElementById('btn-doc-prev'),
    btnDocNext: document.getElementById('btn-doc-next'),

    // 多文件导出结果弹窗
    modalExportResults: document.getElementById('modal-export-results'),
    resultList: document.getElementById('result-list'),
    resultCount: document.getElementById('result-count'),
    checkAllResults: document.getElementById('check-all-results'),
    resultFormatSeg: document.getElementById('result-format-seg'),
    btnDownloadSelected: document.getElementById('btn-download-selected'),
    btnCloseResults: document.getElementById('btn-close-results'),
    btnCloseResultsFooter: document.getElementById('btn-close-results-footer'),
    resultPreviewOverlay: document.getElementById('result-preview-overlay'),
    resultPreviewImg: document.getElementById('result-preview-img'),
    resultPreviewTitle: document.getElementById('result-preview-title'),
    resultPreviewPage: document.getElementById('result-preview-page'),
    btnPrevPreview: document.getElementById('btn-preview-prev'),
    btnNextPreview: document.getElementById('btn-preview-next'),
    btnClosePreview: document.getElementById('btn-close-preview'),

    fileInputDoc: document.getElementById('file-input-doc'),
    stampCategories: document.getElementById('stamp-categories'),
    stampSearch: document.getElementById('stamp-search'),
    btnToggleAllFolders: document.getElementById('btn-toggle-all-folders'),
    btnChangeDir: document.getElementById('btn-change-dir'),
    folderInputFallback: document.getElementById('folder-input-fallback'),
    
    btnAddTempStamp: document.getElementById('btn-add-temp-stamp'),
    inputTempStamp: document.getElementById('input-temp-stamp'),

    btnResetDoc: document.getElementById('btn-reset-doc'),
    btnClearStamps: document.getElementById('btn-clear-stamps'),

    btnZoomIn: document.getElementById('btn-zoom-in'),
    btnZoomOut: document.getElementById('btn-zoom-out'),
    btnZoomReset: document.getElementById('btn-zoom-reset'),
    zoomLevelText: document.getElementById('zoom-level'),

    // 文档旋转按钮（新增）
    btnRotateLeft: document.getElementById('btn-rotate-left'),
    btnRotateRight: document.getElementById('btn-rotate-right'),

    pageControls: document.getElementById('page-controls'),
    btnPrevPage: document.getElementById('btn-prev-page'),
    btnNextPage: document.getElementById('btn-next-page'),
    pageInfo: document.getElementById('page-info'),

    propEmptyTip: document.getElementById('prop-empty-tip'),
    propControls: document.getElementById('prop-controls'),
    propScale: document.getElementById('prop-scale'),
    propScaleVal: document.getElementById('prop-scale-val'),
    propRotate: document.getElementById('prop-rotate'),
    propRotateVal: document.getElementById('prop-rotate-val'),
    propOpacity: document.getElementById('prop-opacity'),
    propOpacityVal: document.getElementById('prop-opacity-val'),
    propBlend: document.getElementById('prop-blend'),
    btnDeleteStamp: document.getElementById('btn-delete-stamp'),
    btnRotMinus90: document.getElementById('btn-rot--90'),
    btnRot0: document.getElementById('btn-rot-0'),
    btnRot90: document.getElementById('btn-rot-90'),

    // 印章滤镜与调色
    propFilter: document.getElementById('prop-filter'),
    propColorEnable: document.getElementById('prop-color-enable'),
    colorPaletteBox: document.getElementById('color-palette-box'),
    propCustomColor: document.getElementById('prop-custom-color'),
    colorDots: document.querySelectorAll('.color-dot'),

    // 夜间模式 & 开屏说明
    btnToggleTheme: document.getElementById('btn-toggle-theme'),
    btnHelp: document.getElementById('btn-help'),
    onboardOverlay: document.getElementById('onboard-overlay'),
    onboardDontAgain: document.getElementById('onboard-dont-again'),
    btnOnboardStart: document.getElementById('btn-onboard-start')
};

// --- 印章制作器融合桥接（三栏布局模式切换） ---
const sealMakerBridge = {
    initialized: false,
    init() {
        // 模式切换按钮
        document.querySelectorAll('.mode-btn').forEach(btn => {
            btn.addEventListener('click', () => this.switchMode(btn.dataset.mode));
        });

        // 右侧印章制作面板：两个快捷按钮
        document.getElementById('btn-maker-random')?.addEventListener('click', () => {
            if (window.SealMaker) {
                window.SealMaker.randomizeAging();
                showToast('🎲 已生成新的随机做旧效果');
            }
        });
        // 导出PNG（下载）
        document.getElementById('btn-maker-download-png')?.addEventListener('click', () => {
            if (!window.SealMaker) return;
            window.SealMaker.exportPNG();
            showToast('📥 PNG 已开始下载');
        });
        // 存入库（持久化参数）
        document.getElementById('btn-maker-save-library')?.addEventListener('click', () => this.saveToLibrary());

        // 左侧印章库「自制印章」条目的编辑/删除按钮（事件委托）
        document.addEventListener('click', (e) => {
            const editBtn = e.target.closest('.custom-seal-edit');
            const delBtn = e.target.closest('.custom-seal-delete');
            if (editBtn) {
                const id = Number(editBtn.dataset.id);
                this.loadCustomSealForEdit(id);
            }
            if (delBtn) {
                e.stopPropagation();
                const id = Number(delBtn.dataset.id);
                this.deleteCustomSealFromLibrary(id);
            }
        });
    },

    switchMode(mode) {
        const isMaker = mode === 'maker';

        document.querySelectorAll('.mode-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mode === mode);
        });
        // maker 模式显示印章制作 dock、隐藏文档操作 dock；stamp 模式相反
        document.getElementById('maker-dock-wrapper').classList.toggle('hidden', !isMaker);
        document.querySelector('.bottom-dock-wrapper').classList.toggle('hidden', isMaker);
        if (isMaker) document.getElementById('page-controls').style.display = 'none';

        const docCanvas = document.getElementById('doc-canvas');
        const stampLayer = document.getElementById('stamp-layer');
        const sealCanvas = document.getElementById('seal-canvas');
        const dropZone = document.getElementById('drop-zone-overlay');

        if (isMaker) {
            docCanvas?.classList.add('hidden');
            stampLayer?.classList.add('hidden');
            sealCanvas?.classList.remove('hidden');
            dropZone?.classList.add('hidden');
            document.getElementById('multi-mode-bar')?.classList.add('hidden');
            dom.btnDocPrev?.classList.add('hidden');
            dom.btnDocNext?.classList.add('hidden');
        } else {
            docCanvas?.classList.remove('hidden');
            stampLayer?.classList.remove('hidden');
            sealCanvas?.classList.add('hidden');
            if (!state.doc.file) dropZone?.classList.remove('hidden');
            else dropZone?.classList.add('hidden');
            updateMultiDocUI();
        }

        const propContent = document.getElementById('prop-content');
        const propContentMaker = document.getElementById('prop-content-maker');
        const rightTitle = document.getElementById('right-panel-title');

        if (isMaker) {
            propContent?.classList.add('hidden');
            propContentMaker?.classList.remove('hidden');
            rightTitle.innerHTML = '<i class="fa-solid fa-pen-ruler"></i> 印章制作 · 参数面板';
        } else {
            propContent?.classList.remove('hidden');
            propContentMaker?.classList.add('hidden');
            rightTitle.innerHTML = '<i class="fa-solid fa-sliders"></i> 印章微调面板';
            updatePropUI();
        }

        if (isMaker && !this.initialized && window.SealMaker) {
            if (SealMaker.init()) this.initialized = true;
        }
    },

    async saveToLibrary() {
        if (!window.SealMaker) return;
        const params = SealMaker.snapshot();
        const seal = {
            id: Date.now(),
            name: (params.topText || '自制印章').replace(/[\\/:*?"<>|]/g, '_'),
            params: params,
            createdAt: Date.now()
        };
        await saveCustomSeal(seal);
        // 同时把当前状态塞到印章库 → 盖章时会用 params 动态生成
        const newItem = await this._makeLibraryItem(seal);
        // 去重：如果已有同名先删
        state.stampLibrary = state.stampLibrary.filter(s => !(s.folder === '自制印章' && s.name === newItem.name));
        state.stampLibrary.unshift(newItem);
        state.openFolders.add('自制印章');
        renderStampLibraryUI();
        showToast(`💾 印章「${newItem.name}」已存入库（刷新页面也在）`);
    },

    async _makeLibraryItem(seal) {
        // 关键：存 params，盖章时临时调用 SealMaker.renderToDataURL 生成 url
        let url = '';
        if (window.SealMaker) {
            url = SealMaker.renderToDataURL(seal.params);
        }
        return {
            folder: '自制印章',
            name: seal.name,
            url: url,
            params: seal.params,   // 参数快照
            customId: seal.id      // 用于 DB 增删
        };
    },

    async loadAllCustomSeals() {
        const seals = await getAllCustomSeals();
        for (const seal of seals) {
            const item = await this._makeLibraryItem(seal);
            state.stampLibrary.unshift(item);
            state.openFolders.add('自制印章');
        }
    },

    async loadCustomSealForEdit(id) {
        const seals = await getAllCustomSeals();
        const target = seals.find(s => s.id === id);
        if (!target || !window.SealMaker) return;
        // 切到印章制作模式 + 载入参数
        this.switchMode('maker');
        setTimeout(() => {
            SealMaker.loadFromSnapshot(target.params);
            showToast(`✏️ 已载入「${target.name}」参数，可继续编辑`);
        }, 80);
    },

    async deleteCustomSealFromLibrary(id) {
        await deleteCustomSeal(id);
        state.stampLibrary = state.stampLibrary.filter(s => s.customId !== id);
        renderStampLibraryUI();
        showToast('🗑️ 印章已删除');
    }
};

// --- 初始化程序 ---
window.addEventListener('DOMContentLoaded', async () => {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    initEvents();
    sealMakerBridge.init();
    await autoDetectStamps();
});

// 自动读取关联识别目录
async function autoDetectStamps() {
    state.stampLibrary = [];

    let savedHandle = await getSavedDirHandle();

    if (savedHandle) {
        try {
            const options = { mode: 'read' };
            if ((await savedHandle.queryPermission(options)) === 'granted' || 
                (await savedHandle.requestPermission(options)) === 'granted') {
                await scanDirectoryHandle(savedHandle, '');
                updateDirStatus(`已加载目录 [${savedHandle.name}] - ${state.stampLibrary.length} 印章`, false);
            } else {
                savedHandle = null;
            }
        } catch (e) { savedHandle = null; }
    }

    // 如果没有目录句柄，尝试 stamps.json
    if (!savedHandle) {
        try {
            const resp = await fetch('./stamps.json');
            if (resp.ok) {
                state.stampLibrary = await resp.json();
                updateDirStatus(`已加载 ${state.stampLibrary.length} 个印章`, false);
            }
        } catch (e) {}
    }

    // 关键：自制印章始终加载（独立于目录/stamps.json）
    await sealMakerBridge.loadAllCustomSeals();

    if (state.stampLibrary.length === 0) {
        updateDirStatus('可点击更改目录', true);
    }

    renderStampLibraryUI();
}

// 更改识别目录
async function selectAndSaveNewDirectory() {
    if ('showDirectoryPicker' in window) {
        try {
            const dirHandle = await window.showDirectoryPicker();
            await saveDirHandle(dirHandle);
            state.stampLibrary = [];
            state.openFolders.clear();
            await scanDirectoryHandle(dirHandle, '');
            updateDirStatus(`当前目录 [${dirHandle.name}] - ${state.stampLibrary.length} 印章`, false);
            renderStampLibraryUI();
        } catch (err) {
            if (err.name !== 'AbortError') console.error(err);
        }
    } else {
        dom.folderInputFallback.click();
    }
}

function updateDirStatus(text, isActionRequired) {
    if (!dom.dirStatus) return;
    if (isActionRequired) {
        dom.dirStatus.innerHTML = `<i class="fa-solid fa-folder-plus"></i> ${text}`;
    } else {
        dom.dirStatus.innerHTML = `<i class="fa-solid fa-circle-check" style="color:var(--accent-green)"></i> ${text}`;
    }
}

async function scanDirectoryHandle(dirHandle, currentPath) {
    for await (const entry of dirHandle.values()) {
        if (entry.kind === 'directory') {
            await scanDirectoryHandle(entry, entry.name);
        } else if (entry.kind === 'file' && entry.name.toLowerCase().endsWith('.png')) {
            const file = await entry.getFile();
            const url = URL.createObjectURL(file);
            state.stampLibrary.push({
                folder: currentPath || '未分类印章',
                name: entry.name.replace('.png', ''),
                url: url
            });
        }
    }
}

// 渲染印章库
function renderStampLibraryUI() {
    const query = dom.stampSearch.value.trim().toLowerCase();
    dom.stampCategories.innerHTML = '';

    if (state.stampLibrary.length === 0) {
        dom.stampCategories.innerHTML = `
            <div class="empty-tip">
                <i class="fa-solid fa-folder-open"></i>
                <p>未找到透明印章</p>
                <p style="font-size:11px; margin-top:4px; opacity:0.7;">可使用“临时上传”或点击“目录”</p>
            </div>`;
        return;
    }

    const groups = {};
    state.stampLibrary.forEach(item => {
        if (query && !item.name.toLowerCase().includes(query) && !item.folder.toLowerCase().includes(query)) return;
        if (!groups[item.folder]) groups[item.folder] = [];
        groups[item.folder].push(item);
    });

    Object.keys(groups).sort().forEach(folderName => {
        const isOpen = query.length > 0 ? true : state.openFolders.has(folderName);

        const folderEl = document.createElement('div');
        folderEl.className = `folder-group ${isOpen ? 'open' : ''}`;
        folderEl.setAttribute('data-folder', folderName);

        const titleEl = document.createElement('div');
        titleEl.className = 'folder-title';
        titleEl.innerHTML = `
            <div class="folder-title-left">
                <i class="fa-solid fa-chevron-right chevron-icon"></i>
                <i class="fa-regular fa-folder"></i>
                <span>${folderName}</span>
            </div>
            <span class="folder-count-badge">${groups[folderName].length}</span>
        `;

        const collapseWrapper = document.createElement('div');
        collapseWrapper.className = 'folder-collapse-wrapper';

        const collapseInner = document.createElement('div');
        collapseInner.className = 'folder-collapse-inner';

        const gridEl = document.createElement('div');
        gridEl.className = 'stamp-grid';

        groups[folderName].forEach(stamp => {
            const card = document.createElement('div');
            card.className = 'stamp-item';
            card.draggable = true;

            // 自制印章右上角加编辑/删除按钮
            const isCustom = stamp.folder === '自制印章' && stamp.customId;
            const actionHtml = isCustom ? `
                <div class="custom-seal-actions">
                    <button class="custom-seal-btn custom-seal-edit" data-id="${stamp.customId}" title="编辑印章">
                        <i class="fa-solid fa-pen-to-square"></i>
                    </button>
                    <button class="custom-seal-btn custom-seal-delete" data-id="${stamp.customId}" title="删除印章">
                        <i class="fa-solid fa-trash-can"></i>
                    </button>
                </div>` : '';

            card.innerHTML = `${actionHtml}<img src="${stamp.url}" alt="${stamp.name}"><span>${stamp.name}</span>`;

            card.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', JSON.stringify(stamp));
            });
            card.addEventListener('click', (e) => {
                // 点编辑/删除按钮时不触发盖章
                if (e.target.closest('.custom-seal-btn')) return;
                addStampToCanvas(stamp);
                closeModals();
            });

            gridEl.appendChild(card);
        });

        collapseInner.appendChild(gridEl);
        collapseWrapper.appendChild(collapseInner);

        titleEl.addEventListener('click', () => {
            const currentlyOpen = folderEl.classList.contains('open');
            if (currentlyOpen) {
                folderEl.classList.remove('open');
                state.openFolders.delete(folderName);
            } else {
                folderEl.classList.add('open');
                state.openFolders.add(folderName);
            }
        });

        folderEl.appendChild(titleEl);
        folderEl.appendChild(collapseWrapper);
        dom.stampCategories.appendChild(folderEl);
    });
}

// 弹窗逻辑
function openLeftModal() {
    dom.sidebarLeft.classList.add('show');
    dom.modalBackdrop.classList.add('show');
}
function openRightModal() {
    dom.sidebarRight.classList.add('show');
    dom.modalBackdrop.classList.add('show');
}
function openExportModal() {
    if (dom.inputCustomFilename) {
        dom.inputCustomFilename.placeholder = `请输入导出文件名，默认使用原文件名`;
    }
    dom.modalExportFormat.classList.add('show');
    dom.modalBackdrop.classList.add('show');
}
function closeModals() {
    dom.sidebarLeft.classList.remove('show');
    dom.sidebarRight.classList.remove('show');
    if (dom.modalExportFormat) dom.modalExportFormat.classList.remove('show');
    if (dom.modalExportResults) dom.modalExportResults.classList.remove('show');
    if (dom.resultPreviewOverlay) dom.resultPreviewOverlay.classList.remove('show');
    dom.modalBackdrop.classList.remove('show');
}

// 重置清空画布文档（含多文件状态）
function resetDocument() {
    state.docs.forEach(d => {
        if (d.imageObjectUrl) URL.revokeObjectURL(d.imageObjectUrl);
    });

    state.docs = [];
    state.activeDocIndex = 0;
    state.sealMode = 'single';
    state.doc = createEmptyDoc();
    state.placedStamps = state.doc.placedStamps;
    state.selectedStampId = null;
    closeResultsModal();

    const ctx = dom.docCanvas.getContext('2d');
    ctx.clearRect(0, 0, dom.docCanvas.width, dom.docCanvas.height);
    dom.docCanvas.width = 0;
    dom.docCanvas.height = 0;
    dom.stampLayer.innerHTML = '';

    // 清空画布舞台尺寸与变换，避免上一份文件的画布占位残留
    dom.canvasStage.style.width = '0px';
    dom.canvasStage.style.height = '0px';
    dom.canvasStage.style.transform = '';
    dom.canvasStage.classList.add('hidden');
    state.zoom = 1.0;
    state.panX = 0;
    state.panY = 0;
    if (dom.zoomLevelText) dom.zoomLevelText.textContent = '100%';

    dom.pageControls.style.display = 'none';
    dom.dropZone.classList.remove('hidden');
    dom.fileInputDoc.value = '';
    updatePropUI();
    updateMultiDocUI();
}

// 清除当前页面印章
function clearCurrentPageStamps() {
    state.placedStamps[state.doc.currentPage] = [];
    deselectStamp();
    renderStampsForCurrentPage();
}

function generateDefaultBaseFilename() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const dateStr = `${year}${month}${day}`;

    let rawFileName = '文档';
    if (state.doc.file && state.doc.file.name) {
        rawFileName = state.doc.file.name.replace(/\.[^/.]+$/, "");
    }

    const usedStampNames = [];
    Object.values(state.placedStamps).forEach(pageStamps => {
        pageStamps.forEach(stamp => {
            if (stamp.name && !usedStampNames.includes(stamp.name)) {
                usedStampNames.push(stamp.name);
            }
        });
    });

    const stampsStr = usedStampNames.length > 0 ? usedStampNames.join('_') : '已盖章';
    return `${dateStr}_${rawFileName}_${stampsStr}`;
}

function generateExportFilename(extension) {
    const customName = dom.inputCustomFilename ? dom.inputCustomFilename.value.trim() : '';
    if (customName) {
        const sanitizedName = customName.replace(/\.[^/.]+$/, "");
        return `${sanitizedName}.${extension}`;
    }
    return `${generateDefaultBaseFilename()}.${extension}`;
}

// --- 事件绑定 ---
function initEvents() {
    dom.btnToggleLeftSidebar?.addEventListener('click', openLeftModal);
    dom.btnToggleRightSidebar?.addEventListener('click', openRightModal);
    
    dom.btnOpenExportModal?.addEventListener('click', () => {
        if (!state.doc.file || !state.doc.originalWidth) {
            showToast('当前画布暂无内容，请先上传文档！');
            return;
        }
        if (state.docs.length > 1) {
            openResultsModal();
        } else {
            openExportModal();
        }
    });
    
    dom.modalBackdrop?.addEventListener('click', closeModals);
    document.querySelectorAll('.btn-close-modal, .btn-close-export-modal').forEach(btn => btn.addEventListener('click', closeModals));

    // 多文件盖章方式与切换
    document.querySelectorAll('[data-sealmode]').forEach(btn => {
        btn.addEventListener('click', () => setSealMode(btn.dataset.sealmode));
    });
    dom.btnDocPrev?.addEventListener('click', () => switchDocument(-1));
    dom.btnDocNext?.addEventListener('click', () => switchDocument(1));

    // 多文件导出结果弹窗
    dom.btnCloseResults?.addEventListener('click', closeResultsModal);
    dom.btnCloseResultsFooter?.addEventListener('click', closeResultsModal);
    dom.checkAllResults?.addEventListener('change', (e) => {
        const checked = e.target.checked;
        resultsState.items.forEach(item => { item.selected = checked; });
        renderResultSelectionState();
    });
    dom.resultFormatSeg?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-format]');
        if (!btn) return;
        resultsState.format = btn.dataset.format;
        dom.resultFormatSeg.querySelectorAll('button').forEach(b => {
            b.classList.toggle('active', b === btn);
        });
    });
    dom.resultList?.addEventListener('click', (e) => {
        const thumb = e.target.closest('.result-thumb');
        if (thumb) {
            const idx = Number(thumb.dataset.index);
            const doc = resultsState.items[idx]?.doc;
            if (doc) openResultPreview(idx, getPreviewPage(doc));
            return;
        }
        const dl = e.target.closest('.result-download-one');
        if (dl) {
            downloadResultItem(Number(dl.dataset.index));
        }
    });
    dom.resultList?.addEventListener('change', (e) => {
        if (!e.target.matches('[data-role="select"]')) return;
        const idx = Number(e.target.dataset.index);
        if (resultsState.items[idx]) {
            resultsState.items[idx].selected = e.target.checked;
            renderResultSelectionState();
        }
    });
    dom.btnDownloadSelected?.addEventListener('click', downloadSelectedResults);
    dom.btnClosePreview?.addEventListener('click', closeResultPreview);
    dom.btnPrevPreview?.addEventListener('click', () => changePreviewPage(-1));
    dom.btnNextPreview?.addEventListener('click', () => changePreviewPage(1));
    dom.resultPreviewOverlay?.addEventListener('click', (e) => {
        if (e.target === dom.resultPreviewOverlay) closeResultPreview();
    });

    // 导出格式切换
    document.querySelectorAll('.format-card').forEach(card => {
        card.addEventListener('click', (e) => {
            document.querySelectorAll('.format-card').forEach(c => c.classList.remove('active'));
            const target = e.currentTarget;
            target.classList.add('active');
            state.selectedExportFormat = target.getAttribute('data-format');
        });
    });

    // 确认导出
    dom.btnConfirmExport.addEventListener('click', () => {
        exportDocument(state.selectedExportFormat);
        closeModals();
    });

    dom.btnChangeDir.addEventListener('click', selectAndSaveNewDirectory);
    dom.btnTriggerDropZone.addEventListener('click', () => dom.fileInputDoc.click());

    dom.btnResetDoc.addEventListener('click', resetDocument);
    dom.btnClearStamps.addEventListener('click', clearCurrentPageStamps);

    // 临时上传印章
    dom.btnAddTempStamp.addEventListener('click', () => dom.inputTempStamp.click());
    dom.inputTempStamp.addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            const url = URL.createObjectURL(file);
            const stampName = file.name.replace(/\.[^/.]+$/, "");
            
            const tempStamp = {
                folder: '临时印章',
                name: stampName,
                url: url
            };

            state.stampLibrary.unshift(tempStamp);
            state.openFolders.add('临时印章');
            renderStampLibraryUI();

            addStampToCanvas(tempStamp);
            closeModals();
            e.target.value = '';
        }
    });

    dom.fileInputDoc.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length) loadDocuments(e.target.files);
    });

    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
        e.preventDefault();
        if (e.dataTransfer.files && e.dataTransfer.files.length) {
            loadDocuments(e.dataTransfer.files);
        }
    });

    dom.stampSearch.addEventListener('input', renderStampLibraryUI);

    dom.btnToggleAllFolders.addEventListener('click', () => {
        const allGroups = dom.stampCategories.querySelectorAll('.folder-group');
        let anyClosed = false;
        allGroups.forEach(el => {
            if (!el.classList.contains('open')) anyClosed = true;
        });

        allGroups.forEach(groupEl => {
            const folderName = groupEl.getAttribute('data-folder');
            if (anyClosed) {
                groupEl.classList.add('open');
                state.openFolders.add(folderName);
            } else {
                groupEl.classList.remove('open');
                state.openFolders.delete(folderName);
            }
        });
    });

    // 平移与缩放手势
    const handlePanOrPinchStart = (e) => {
        if (e.touches && e.touches.length === 2) {
            state.isPanning = false;
            touchZoomState.isPinching = true;
            touchZoomState.initialDist = Math.hypot(
                e.touches[0].clientX - e.touches[1].clientX,
                e.touches[0].clientY - e.touches[1].clientY
            );
            touchZoomState.initialZoom = state.zoom;
        } else if (e.target === dom.viewport || e.target === dom.docCanvas || e.target === dom.stampLayer) {
            touchZoomState.isPinching = false;
            state.isPanning = true;
            const coords = getEventCoords(e);
            state.startPanX = coords.clientX - state.panX;
            state.startPanY = coords.clientY - state.panY;
            deselectStamp();
        }
    };

    const handlePanOrPinchMove = (e) => {
        if (touchZoomState.isPinching && e.touches && e.touches.length === 2) {
            const currentDist = Math.hypot(
                e.touches[0].clientX - e.touches[1].clientX,
                e.touches[0].clientY - e.touches[1].clientY
            );
            if (touchZoomState.initialDist > 0) {
                const factor = currentDist / touchZoomState.initialDist;
                setZoom(touchZoomState.initialZoom * factor);
            }
        } else if (state.isPanning) {
            const coords = getEventCoords(e);
            state.panX = coords.clientX - state.startPanX;
            state.panY = coords.clientY - state.startPanY;
            applyTransform();
        }
    };

    const handlePanOrPinchEnd = (e) => {
        if (e.touches && e.touches.length < 2) {
            touchZoomState.isPinching = false;
        }
        if (!e.touches || e.touches.length === 0) {
            state.isPanning = false;
        }
    };

    dom.viewport.addEventListener('mousedown', handlePanOrPinchStart);
    window.addEventListener('mousemove', handlePanOrPinchMove);
    window.addEventListener('mouseup', handlePanOrPinchEnd);

    dom.viewport.addEventListener('touchstart', handlePanOrPinchStart, { passive: true });
    window.addEventListener('touchmove', handlePanOrPinchMove, { passive: true });
    window.addEventListener('touchend', handlePanOrPinchEnd);

    dom.viewport.addEventListener('wheel', (e) => {
        e.preventDefault();
        setZoom(state.zoom * (e.deltaY < 0 ? 1.08 : 0.92));
    });

    dom.btnZoomIn.addEventListener('click', () => setZoom(state.zoom * 1.15));
    dom.btnZoomOut.addEventListener('click', () => setZoom(state.zoom / 1.15));
    dom.btnZoomReset.addEventListener('click', resetViewFit);

    // 文档旋转按钮
    dom.btnRotateLeft?.addEventListener('click', () => rotateDocument('left'));
    dom.btnRotateRight?.addEventListener('click', () => rotateDocument('right'));

    dom.btnPrevPage.addEventListener('click', () => switchPage(state.doc.currentPage - 1));
    dom.btnNextPage.addEventListener('click', () => switchPage(state.doc.currentPage + 1));

    // 属性面板调整
    dom.propScale.addEventListener('input', (e) => {
        updateSelectedStamp({ scale: parseFloat(e.target.value) / 100 });
        dom.propScaleVal.textContent = e.target.value + '%';
    });
    dom.propRotate.addEventListener('input', (e) => {
        updateSelectedStamp({ rotation: parseInt(e.target.value) });
        dom.propRotateVal.textContent = e.target.value + '°';
    });
    dom.propOpacity.addEventListener('input', (e) => {
        updateSelectedStamp({ opacity: parseFloat(e.target.value) / 100 });
        dom.propOpacityVal.textContent = e.target.value + '%';
    });
    dom.propBlend.addEventListener('change', (e) => {
        updateSelectedStamp({ blendMode: e.target.value });
    });
    dom.btnDeleteStamp.addEventListener('click', deleteSelectedStamp);
    dom.btnRotMinus90.addEventListener('click', () => adjustRotation(-90));
    dom.btnRot0.addEventListener('click', () => updateSelectedStamp({ rotation: 0 }));
    dom.btnRot90.addEventListener('click', () => adjustRotation(90));

    // 滤镜切换
    dom.propFilter?.addEventListener('change', (e) => {
        updateSelectedStamp({ filterType: e.target.value });
    });

    // 启用/关闭颜色叠加
    dom.propColorEnable?.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        updateSelectedStamp({ colorOverlayEnabled: enabled });
        dom.colorPaletteBox.style.opacity = enabled ? '1' : '0.5';
        dom.colorPaletteBox.style.pointerEvents = enabled ? 'auto' : 'none';
    });

    // 预设色块快速选择
    dom.colorDots?.forEach(dot => {
        dot.addEventListener('click', (e) => {
            const color = e.currentTarget.getAttribute('data-color');
            dom.colorDots.forEach(d => d.classList.remove('active'));
            e.currentTarget.classList.add('active');
            dom.propCustomColor.value = color;
            updateSelectedStamp({ overlayColor: color });
        });
    });

    // 自定义颜色拾取
    dom.propCustomColor?.addEventListener('input', (e) => {
        const color = e.target.value;
        dom.colorDots.forEach(d => d.classList.remove('active'));
        updateSelectedStamp({ overlayColor: color });
    });

    // 夜间模式切换
    dom.btnToggleTheme?.addEventListener('click', toggleTheme);
    updateThemeButtonIcon();

    // 开屏使用说明
    dom.btnHelp?.addEventListener('click', showOnboard);
    dom.btnOnboardStart?.addEventListener('click', () => {
        if (dom.onboardDontAgain.checked) {
            try { localStorage.setItem(ONBOARD_STORAGE_KEY, '1'); } catch (e) {}
        }
        hideOnboard();
    });

    dom.onboardOverlay?.addEventListener('click', (e) => {
        if (e.target === dom.onboardOverlay) hideOnboard();
    });

    if (shouldShowOnboard()) {
        setTimeout(showOnboard, 600);
    }
}

// --- 加载与绘制文档 ---
function createDocEntry(file) {
    const doc = createEmptyDoc();
    doc.file = file;
    doc.name = file.name || '未命名文档';
    return doc;
}

function isPdfFile(file) {
    return file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
}

function isSupportedDoc(file) {
    if (!file) return false;
    if (isPdfFile(file)) return true;
    if (file.type && file.type.startsWith('image/')) return true;
    return /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '');
}

// 单个文件入口（保持原有流程）
async function loadDocument(file) {
    await loadDocuments([file]);
}

// 多文件入口：单文件沿用原流程，多文件进入逐份/批量盖章流程
async function loadDocuments(fileList) {
    const files = Array.from(fileList || []).filter(isSupportedDoc);
    if (!files.length) {
        showToast('仅支持 PNG、JPG、WEBP、PDF 格式文档');
        return;
    }

    resetDocument();

    const docs = files.map(createDocEntry);
    const preparedDocs = [];

    for (let i = 0; i < docs.length; i++) {
        if (docs.length > 1) {
            showToast(`正在加载 ${i + 1}/${docs.length}：${docs[i].name}`);
        }
        try {
            await prepareDoc(docs[i]);
            preparedDocs.push(docs[i]);
        } catch (e) {
            console.error(e);
            showToast(`文件加载失败：${docs[i].name}`);
        }
    }

    if (!preparedDocs.length) {
        resetDocument();
        showToast('文件加载失败，请检查文件是否损坏');
        return;
    }

    state.docs = preparedDocs;
    state.activeDocIndex = 0;
    state.doc = state.docs[0];
    state.placedStamps = state.doc.placedStamps;
    state.sealMode = state.docs.length > 1 ? 'sequence' : 'single';
    dom.dropZone.classList.add('hidden');

    await renderActiveDoc();
    updateMultiDocUI();
    resetViewFit();

    if (state.docs.length > 1) {
        showToast(`已加载 ${state.docs.length} 份文件，可选择逐份或批量盖章`);
    } else {
        showToast('文档加载完成');
    }
}

async function prepareDoc(doc) {
    if (isPdfFile(doc.file)) {
        doc.type = 'pdf';
        const buffer = await doc.file.arrayBuffer();
        doc.pdfDoc = await pdfjsLib.getDocument({ data: buffer }).promise;
        doc.totalPages = doc.pdfDoc.numPages;
        doc.currentPage = 1;

        const page = await doc.pdfDoc.getPage(1);
        const rotation = normalizeAngle(page.rotate || 0);
        const viewport = page.getViewport({ scale: 2.0, rotation });
        doc.originalWidth = viewport.width;
        doc.originalHeight = viewport.height;
        doc.pageDims[1] = { w: viewport.width, h: viewport.height };
    } else {
        doc.type = 'image';
        doc.totalPages = 1;
        doc.currentPage = 1;

        await new Promise((resolve) => {
            const objectUrl = URL.createObjectURL(doc.file);
            const img = new Image();
            img.onload = () => {
                doc.imageObj = img;
                doc.imageFile = doc.file;
                doc.imageObjectUrl = objectUrl;
                doc.originalWidth = img.naturalWidth || img.width;
                doc.originalHeight = img.naturalHeight || img.height;
                doc.pageDims[1] = { w: doc.originalWidth, h: doc.originalHeight };
                resolve();
            };
            img.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                showToast(`图片加载失败：${doc.name}`);
                resolve();
            };
            img.src = objectUrl;
        });
    }
    doc.loaded = true;
}

async function renderActiveDoc() {
    state.doc = state.docs[state.activeDocIndex] || createEmptyDoc();
    state.placedStamps = state.doc.placedStamps;
    state.selectedStampId = null;

    if (!state.doc.file) {
        updatePropUI();
        return;
    }

    if (state.doc.type === 'pdf') {
        dom.pageControls.style.display = 'flex';
        await renderPDFPage(state.doc.currentPage);
    } else {
        dom.pageControls.style.display = 'none';
        await renderImageFile(state.doc.file);
    }
    updatePropUI();
}

// 切换当前盖章文件
async function goToDoc(index) {
    if (index < 0 || index >= state.docs.length) return;
    state.activeDocIndex = index;
    state.doc = state.docs[index];
    state.placedStamps = state.doc.placedStamps;
    state.selectedStampId = null;
    updatePropUI();

    if (state.doc.type === 'pdf') {
        dom.pageControls.style.display = 'flex';
        await renderPDFPage(state.doc.currentPage);
    } else {
        dom.pageControls.style.display = 'none';
        await renderImageFile(state.doc.file);
    }

    updateMultiDocUI();
    resetViewFit();
    const base = (state.doc.name || '').replace(/\.[^/.]+$/, '');
    showToast(`第 ${index + 1}/${state.docs.length} 份：${base}`);
}

function switchDocument(delta) {
    goToDoc(state.activeDocIndex + delta);
}

// 多文件盖章模式：逐份 / 批量
async function setSealMode(mode) {
    if (state.docs.length < 2) return;
    state.sealMode = mode;

    if (mode === 'batch' && state.activeDocIndex !== 0) {
        await goToDoc(0);
    }

    updateMultiDocUI();

    if (mode === 'batch') {
        showToast(`批量盖章：在第一份文件调整印章，导出时自动套用到其余 ${state.docs.length - 1} 份`);
    } else {
        showToast('逐份盖章：使用画布两侧按钮切换文件，分别调整印章');
    }
}

function updateMultiDocUI() {
    const isMulti = state.docs.length > 1;
    dom.multiModeBar?.classList.toggle('hidden', !isMulti);

    const showNav = isMulti && state.sealMode === 'sequence';
    dom.btnDocPrev?.classList.toggle('hidden', !showNav);
    dom.btnDocNext?.classList.toggle('hidden', !showNav);

    if (dom.multiDocIndicator) {
        dom.multiDocIndicator.textContent = isMulti ? `${state.activeDocIndex + 1}/${state.docs.length}` : '';
    }

    document.querySelectorAll('[data-sealmode]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.sealmode === state.sealMode);
    });

    if (dom.btnDocPrev) dom.btnDocPrev.disabled = state.activeDocIndex <= 0;
    if (dom.btnDocNext) dom.btnDocNext.disabled = state.activeDocIndex >= state.docs.length - 1;
}

function renderImageFile(file) {
    return new Promise((resolve) => {
        const paint = (img) => {
            state.doc.imageObj = img;
            applyImageToDocCanvas(img);
            syncStageSize();
            renderStampsForCurrentPage();
            resolve();
        };

        // 同一 File 复用已解码的图片对象（旋转时走这条分支，不再重新解码）
        if (state.doc.imageObj && state.doc.imageFile === file) {
            paint(state.doc.imageObj);
            return;
        }

        const objectUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            if (state.doc.imageObjectUrl) URL.revokeObjectURL(state.doc.imageObjectUrl);
            state.doc.imageObjectUrl = objectUrl;
            state.doc.imageFile = file;
            paint(img);
        };
        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            showToast('图片加载失败，请更换文件');
            resolve();
        };
        img.src = objectUrl;
    });
}

// 按当前旋转角把图片绘制到 docCanvas 上
function applyImageToDocCanvas(img) {
    const rot = normalizeAngle(state.doc.rotation || 0);
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const swapped = (rot === 90 || rot === 270);

    const cw = swapped ? ih : iw;
    const ch = swapped ? iw : ih;

    state.doc.originalWidth = cw;
    state.doc.originalHeight = ch;
    dom.docCanvas.width = cw;
    dom.docCanvas.height = ch;

    const ctx = dom.docCanvas.getContext('2d');
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(img, -iw / 2, -ih / 2);
    ctx.restore();
}

async function renderPDFPage(pageNum) {
    const page = await state.doc.pdfDoc.getPage(pageNum);
    // pdf.js 会把 rotation 合并计算，90/270 时自动交换宽高
    const rotation = normalizeAngle((page.rotate || 0) + (state.doc.rotation || 0));
    const viewport = page.getViewport({ scale: 2.0, rotation });

    state.doc.currentPage = pageNum;
    state.doc.originalWidth = viewport.width;
    state.doc.originalHeight = viewport.height;
    state.doc.pageDims[pageNum] = { w: viewport.width, h: viewport.height };
    dom.docCanvas.width = viewport.width;
    dom.docCanvas.height = viewport.height;
    syncStageSize();
    
    const ctx = dom.docCanvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport: viewport }).promise;

    dom.pageInfo.textContent = `${pageNum}/${state.doc.totalPages}`;
    syncStageSize();
    renderStampsForCurrentPage();
}

function syncStageSize() {
    dom.canvasStage.classList.remove('hidden');
    dom.stampLayer.style.width = dom.docCanvas.width + 'px';
    dom.stampLayer.style.height = dom.docCanvas.height + 'px';
    dom.canvasStage.style.width = dom.docCanvas.width + 'px';
    dom.canvasStage.style.height = dom.docCanvas.height + 'px';
}

function switchPage(pageNum) {
    if (pageNum < 1 || pageNum > state.doc.totalPages) return;
    state.doc.currentPage = pageNum;
    deselectStamp();
    renderPDFPage(pageNum);
}

// --- 文档旋转 ---
function normalizeAngle(deg) {
    return ((deg % 360) + 360) % 360;
}

function normalizeStampRotation(deg) {
    const r = normalizeAngle(deg);
    return r > 180 ? r - 360 : r;   // 保持在 (-180, 180]，与滑杆范围一致
}

async function rotateDocument(direction) {
    if (!state.doc.file || !state.doc.originalWidth) {
        showToast('请先上传文档后再旋转');
        return;
    }

    const delta = direction === 'left' ? -90 : 90;
    const oldW = state.doc.originalWidth;
    const oldH = state.doc.originalHeight;

    // 已放置的印章跟随文档做同样的旋转变换
    Object.keys(state.placedStamps).forEach(pageKey => {
        (state.placedStamps[pageKey] || []).forEach(stamp => {
            const cx = stamp.x + stamp.width / 2;
            const cy = stamp.y + stamp.height / 2;

            let ncx, ncy;
            if (delta === 90) {
                // 顺时针：(x, y) -> (oldH - y, x)
                ncx = oldH - cy;
                ncy = cx;
            } else {
                // 逆时针：(x, y) -> (y, oldW - x)
                ncx = cy;
                ncy = oldW - cx;
            }

            stamp.x = ncx - stamp.width / 2;
            stamp.y = ncy - stamp.height / 2;
            stamp.rotation = normalizeStampRotation((stamp.rotation || 0) + delta);
        });
    });

    state.doc.rotation = normalizeAngle((state.doc.rotation || 0) + delta);

    if (state.doc.type === 'pdf') {
        await renderPDFPage(state.doc.currentPage);
    } else if (state.doc.type === 'image') {
        await renderImageFile(state.doc.file);
    }

    updatePropUI();
    resetViewFit();
    showToast(delta === 90 ? '已向右旋转 90°' : '已向左旋转 90°');
}

// --- 印章交互触控 ---
dom.viewport.addEventListener('dragover', (e) => e.preventDefault());
dom.viewport.addEventListener('drop', (e) => {
    e.preventDefault();
    const data = e.dataTransfer.getData('text/plain');
    if (data) {
        try {
            const stampData = JSON.parse(data);
            const rect = dom.docCanvas.getBoundingClientRect();
            const x = (e.clientX - rect.left) / state.zoom;
            const y = (e.clientY - rect.top) / state.zoom;
            addStampToCanvas(stampData, x, y);
        } catch (err) {}
    }
});

function addStampToCanvas(stampData, targetX, targetY) {
    if (!state.doc.file) return;

    // 自制印章：如果没有 url 或 url 为空，用 params 临时生成
    let url = stampData.url;
    if (!url && stampData.params && window.SealMaker) {
        url = SealMaker.renderToDataURL(stampData.params);
    }

    const img = new Image();
    img.src = url;
    img.onload = () => {
        const defaultWidth = Math.max(120, state.doc.originalWidth * 0.18);
        const defaultHeight = defaultWidth * (img.height / img.width);
        
        const x = targetX !== undefined ? targetX - defaultWidth / 2 : (state.doc.originalWidth - defaultWidth) / 2;
        const y = targetY !== undefined ? targetY - defaultHeight / 2 : (state.doc.originalHeight - defaultHeight) / 2;

        const stampInst = {
            id: state.nextStampId++,
            pageNum: state.doc.currentPage,
            name: stampData.name || '印章',
            imgObj: img,
            url: url,
            x, y,
            width: defaultWidth,
            height: defaultHeight,
            rotation: 0,
            opacity: 1.0,
            blendMode: 'multiply',
            filterType: 'none',
            colorOverlayEnabled: false,
            overlayColor: '#d32f2f'
        };

        if (!state.placedStamps[state.doc.currentPage]) {
            state.placedStamps[state.doc.currentPage] = [];
        }
        state.placedStamps[state.doc.currentPage].push(stampInst);
        
        renderStampsForCurrentPage();
        selectStamp(stampInst.id);
    };
}

function renderStampsForCurrentPage() {
    dom.stampLayer.innerHTML = '';
    const currentList = state.placedStamps[state.doc.currentPage] || [];

    currentList.forEach(stamp => {
        const el = document.createElement('div');
        const filterClass = stamp.filterType && stamp.filterType !== 'none' ? `filter-${stamp.filterType}` : '';
        el.className = `placed-stamp ${stamp.id === state.selectedStampId ? 'selected' : ''} ${filterClass}`.trim();
        el.style.left = stamp.x + 'px';
        el.style.top = stamp.y + 'px';
        el.style.width = stamp.width + 'px';
        el.style.height = stamp.height + 'px';
        el.style.transform = `rotate(${stamp.rotation}deg)`;
        el.style.opacity = stamp.opacity;
        el.style.mixBlendMode = stamp.blendMode;

        let displaySrc = stamp.url;
        if (stamp.colorOverlayEnabled && stamp.imgObj) {
            const coloredCanvas = createColorOverlayCanvas(stamp.imgObj, stamp.overlayColor);
            displaySrc = coloredCanvas.toDataURL();
        }

        el.innerHTML = `<img src="${displaySrc}">`;

        if (stamp.id === state.selectedStampId) {
            const rotateHandle = document.createElement('div');
            rotateHandle.className = 'stamp-handle-rotate';
            rotateHandle.innerHTML = '<i class="fa-solid fa-rotate-right"></i>';
            bindRotateEvent(rotateHandle, stamp);
            el.appendChild(rotateHandle);

            const resizeHandle = document.createElement('div');
            resizeHandle.className = 'stamp-handle-resize';
            bindResizeEvent(resizeHandle, stamp);
            el.appendChild(resizeHandle);
        }

        bindStampMoveEvent(el, stamp);
        dom.stampLayer.appendChild(el);
    });
}

function addSelectionHandles(el, stamp) {
    if (!el.classList.contains('selected')) el.classList.add('selected');
    if (!el.querySelector('.stamp-handle-rotate')) {
        const rh = document.createElement('div');
        rh.className = 'stamp-handle-rotate';
        rh.innerHTML = '<i class="fa-solid fa-rotate-right"></i>';
        bindRotateEvent(rh, stamp);
        el.appendChild(rh);
    }
    if (!el.querySelector('.stamp-handle-resize')) {
        const rsh = document.createElement('div');
        rsh.className = 'stamp-handle-resize';
        bindResizeEvent(rsh, stamp);
        el.appendChild(rsh);
    }
}

function bindStampMoveEvent(el, stamp) {
    const startMove = (e) => {
        e.stopPropagation();
        const coords = getEventCoords(e);
        const startX = coords.clientX, startY = coords.clientY;
        const origX = stamp.x, origY = stamp.y;

        if (state.selectedStampId !== stamp.id) {
            state.selectedStampId = stamp.id;
            addSelectionHandles(el, stamp);
            updatePropUI();
        }

        const onMove = (moveEvent) => {
            const c = getEventCoords(moveEvent);
            stamp.x = origX + (c.clientX - startX) / state.zoom;
            stamp.y = origY + (c.clientY - startY) / state.zoom;
            el.style.left = stamp.x + 'px';
            el.style.top = stamp.y + 'px';
        };

        const onEnd = () => {
            cleanup();
            renderStampsForCurrentPage();
            updatePropUI();
        };
        const cleanup = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onEnd);
            window.removeEventListener('touchmove', onMove);
            window.removeEventListener('touchend', onEnd);
            window.removeEventListener('touchcancel', onEnd);
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onEnd);
        window.addEventListener('touchmove', onMove, { passive: true });
        window.addEventListener('touchend', onEnd);
        window.addEventListener('touchcancel', onEnd);
    };

    el.addEventListener('mousedown', startMove);
    el.addEventListener('touchstart', startMove, { passive: true });
}

function bindRotateEvent(handleEl, stamp) {
    const startRotate = (e) => {
        e.stopPropagation();
        const rect = dom.stampLayer.getBoundingClientRect();
        const cx = rect.left + (stamp.x + stamp.width / 2) * state.zoom;
        const cy = rect.top + (stamp.y + stamp.height / 2) * state.zoom;
        const el = handleEl.closest('.placed-stamp');

        const onMove = (moveEvent) => {
            const coords = getEventCoords(moveEvent);
            let angle = Math.round(Math.atan2(coords.clientY - cy, coords.clientX - cx) * (180 / Math.PI)) + 90;
            if (angle > 180) angle -= 360;
            stamp.rotation = angle;
            if (el) el.style.transform = `rotate(${angle}deg)`;
            updatePropUI();
        };

        const onEnd = () => {
            cleanup();
            renderStampsForCurrentPage();
            updatePropUI();
        };
        const cleanup = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onEnd);
            window.removeEventListener('touchmove', onMove);
            window.removeEventListener('touchend', onEnd);
            window.removeEventListener('touchcancel', onEnd);
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onEnd);
        window.addEventListener('touchmove', onMove, { passive: true });
        window.addEventListener('touchend', onEnd);
        window.addEventListener('touchcancel', onEnd);
    };

    handleEl.addEventListener('mousedown', startRotate);
    handleEl.addEventListener('touchstart', startRotate, { passive: true });
}

function bindResizeEvent(handleEl, stamp) {
    const startResize = (e) => {
        e.stopPropagation();
        const coords = getEventCoords(e);
        const startX = coords.clientX;
        const ratio = stamp.width / stamp.height;
        const origWidth = stamp.width;
        const el = handleEl.closest('.placed-stamp');

        const onMove = (moveEvent) => {
            const c = getEventCoords(moveEvent);
            const dx = (c.clientX - startX) / state.zoom;
            stamp.width = Math.max(30, origWidth + dx);
            stamp.height = stamp.width / ratio;
            if (el) {
                el.style.width = stamp.width + 'px';
                el.style.height = stamp.height + 'px';
            }
            updatePropUI();
        };

        const onEnd = () => {
            cleanup();
            renderStampsForCurrentPage();
            updatePropUI();
        };
        const cleanup = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onEnd);
            window.removeEventListener('touchmove', onMove);
            window.removeEventListener('touchend', onEnd);
            window.removeEventListener('touchcancel', onEnd);
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onEnd);
        window.addEventListener('touchmove', onMove, { passive: true });
        window.addEventListener('touchend', onEnd);
        window.addEventListener('touchcancel', onEnd);
    };

    handleEl.addEventListener('mousedown', startResize);
    handleEl.addEventListener('touchstart', startResize, { passive: true });
}

function selectStamp(id) {
    state.selectedStampId = id;
    renderStampsForCurrentPage();
    updatePropUI();
}

function deselectStamp() {
    state.selectedStampId = null;
    renderStampsForCurrentPage();
    updatePropUI();
}

function updateSelectedStamp(props) {
    if (!state.selectedStampId) return;
    const list = state.placedStamps[state.doc.currentPage] || [];
    const stamp = list.find(s => s.id === state.selectedStampId);
    if (stamp) {
        Object.assign(stamp, props);
        renderStampsForCurrentPage();
        updatePropUI();
    }
}

function deleteSelectedStamp() {
    if (!state.selectedStampId) return;
    let list = state.placedStamps[state.doc.currentPage] || [];
    state.placedStamps[state.doc.currentPage] = list.filter(s => s.id !== state.selectedStampId);
    deselectStamp();
}

function adjustRotation(delta) {
    const list = state.placedStamps[state.doc.currentPage] || [];
    const stamp = list.find(s => s.id === state.selectedStampId);
    if (stamp) updateSelectedStamp({ rotation: (stamp.rotation + delta) % 360 });
}

function updatePropUI() {
    const list = state.placedStamps[state.doc.currentPage] || [];
    const stamp = list.find(s => s.id === state.selectedStampId);

    if (!stamp) {
        dom.propEmptyTip.style.display = 'block';
        dom.propControls.style.display = 'none';
        return;
    }

    dom.propEmptyTip.style.display = 'none';
    dom.propControls.style.display = 'block';
    
    const baseW = state.doc.originalWidth * 0.18;
    dom.propScale.value = Math.round((stamp.width / baseW) * 100);
    dom.propScaleVal.textContent = dom.propScale.value + '%';
    dom.propRotate.value = stamp.rotation;
    dom.propRotateVal.textContent = stamp.rotation + '°';
    dom.propOpacity.value = Math.round(stamp.opacity * 100);
    dom.propOpacityVal.textContent = dom.propOpacity.value + '%';
    dom.propBlend.value = stamp.blendMode;

    // 同步滤镜
    if (dom.propFilter) {
        dom.propFilter.value = stamp.filterType || 'none';
    }

    // 同步颜色叠加
    if (dom.propColorEnable) {
        dom.propColorEnable.checked = !!stamp.colorOverlayEnabled;
        dom.colorPaletteBox.style.opacity = stamp.colorOverlayEnabled ? '1' : '0.5';
        dom.colorPaletteBox.style.pointerEvents = stamp.colorOverlayEnabled ? 'auto' : 'none';
        
        const currentColor = stamp.overlayColor || '#d32f2f';
        dom.propCustomColor.value = currentColor;

        dom.colorDots.forEach(dot => {
            if (dot.getAttribute('data-color').toLowerCase() === currentColor.toLowerCase()) {
                dot.classList.add('active');
            } else {
                dot.classList.remove('active');
            }
        });
    }
}

// --- 缩放与视图 ---
function setZoom(newZoom) {
    state.zoom = Math.min(Math.max(0.2, newZoom), 4.0);
    dom.zoomLevelText.textContent = `${Math.round(state.zoom * 100)}%`;
    applyTransform();
}

function applyTransform() {
    dom.canvasStage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
}

function resetViewFit() {
    if (!state.doc.originalWidth) return;
    const vpW = dom.viewport.clientWidth - 20;
    const vpH = dom.viewport.clientHeight - 20;
    state.zoom = Math.min(vpW / state.doc.originalWidth, vpH / state.doc.originalHeight, 1.0);
    state.panX = 0; state.panY = 0;
    dom.zoomLevelText.textContent = `${Math.round(state.zoom * 100)}%`;
    applyTransform();
}

// --- 页面尺寸 / 批量套印 ---
function getDocPageSize(doc, pageNum) {
    if (doc.type === 'image') {
        return { w: doc.originalWidth, h: doc.originalHeight };
    }
    return doc.pageDims[pageNum] || { w: doc.originalWidth, h: doc.originalHeight };
}

// 获取某文档某页面最终应绘制的印章（批量模式下自动套用第一份的印章）
function getStampsForPage(doc, pageNum) {
    if (state.docs.length > 1 && state.sealMode === 'batch' && doc !== state.docs[0]) {
        return mapBatchStamps(doc, pageNum);
    }
    return doc.placedStamps[pageNum] || [];
}

// 把第一份文件的印章按页面比例映射到目标文件
function mapBatchStamps(targetDoc, pageNum) {
    const srcDoc = state.docs[0];
    if (!srcDoc) return [];

    let srcPage = null;
    if ((srcDoc.placedStamps[pageNum] || []).length) {
        srcPage = pageNum;
    } else if (srcDoc.totalPages === 1) {
        const stampedPage = Object.keys(srcDoc.placedStamps).find(p => (srcDoc.placedStamps[p] || []).length);
        if (stampedPage) srcPage = Number(stampedPage);
    }
    if (srcPage === null) return [];

    const srcStamps = srcDoc.placedStamps[srcPage] || [];
    const srcSize = getDocPageSize(srcDoc, srcPage);
    const tgtSize = getDocPageSize(targetDoc, pageNum);
    if (!srcSize.w || !srcSize.h || !tgtSize.w || !tgtSize.h) return [];

    const k = Math.min(tgtSize.w / srcSize.w, tgtSize.h / srcSize.h);
    return srcStamps.map(stamp => {
        const cx = (stamp.x + stamp.width / 2) / srcSize.w * tgtSize.w;
        const cy = (stamp.y + stamp.height / 2) / srcSize.h * tgtSize.h;
        return {
            ...stamp,
            id: `batch-${stamp.id}-${pageNum}`,
            x: cx - (stamp.width * k) / 2,
            y: cy - (stamp.height * k) / 2,
            width: stamp.width * k,
            height: stamp.height * k
        };
    });
}

// --- 1:1 高保真导出 ---
async function exportDocument(format) {
    if (!state.doc.file) return;
    if (format === 'pdf') await exportAsPDF();
    else await exportAsImage(format);
}

// 串行渲染队列：避免缩略图、预览、导出同时渲染同一个 PDF 页面
let renderQueue = Promise.resolve();
function enqueueRenderTask(task) {
    const run = renderQueue.then(task, task);
    renderQueue = run.then(() => {}, () => {});
    return run;
}

// 通用页面渲染：支持指定文档与渲染比例，供导出 / 缩略图 / 预览复用
function renderDocPageCanvas(doc, pageNum, pdfScale = 2.0) {
    return enqueueRenderTask(() => renderDocPageCanvasTask(doc, pageNum, pdfScale));
}

async function renderDocPageCanvasTask(doc, pageNum, pdfScale = 2.0) {
    const rot = normalizeAngle(doc.rotation || 0);
    const offCanvas = document.createElement('canvas');
    const ctx = offCanvas.getContext('2d');

    if (doc.type === 'image') {
        const img = doc.imageObj;
        if (!img) return null;

        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        const swapped = (rot === 90 || rot === 270);

        offCanvas.width  = swapped ? ih : iw;
        offCanvas.height = swapped ? iw : ih;

        ctx.save();
        ctx.translate(offCanvas.width / 2, offCanvas.height / 2);
        ctx.rotate((rot * Math.PI) / 180);
        ctx.drawImage(img, -iw / 2, -ih / 2);
        ctx.restore();
    } else if (doc.type === 'pdf') {
        if (!doc.pdfDoc) return null;
        const page = await doc.pdfDoc.getPage(pageNum);
        const pageRot = normalizeAngle((page.rotate || 0) + rot);
        const viewport = page.getViewport({ scale: pdfScale, rotation: pageRot });

        offCanvas.width  = viewport.width;
        offCanvas.height = viewport.height;

        await page.render({ canvasContext: ctx, viewport }).promise;
    } else {
        return null;
    }

    // 绘制印章（批量模式下自动使用套印结果）
    const stamps = getStampsForPage(doc, pageNum);
    for (let stamp of stamps) {
        ctx.save();
        ctx.globalAlpha = stamp.opacity;
        ctx.globalCompositeOperation = stamp.blendMode;

        // 设置 Canvas 滤镜效果
        const filterStr = getCanvasFilterString(stamp.filterType);
        if (filterStr !== 'none') {
            ctx.filter = filterStr;
        }

        const cx = stamp.x + stamp.width / 2;
        const cy = stamp.y + stamp.height / 2;
        ctx.translate(cx, cy);
        ctx.rotate((stamp.rotation * Math.PI) / 180);

        // 如果开启了颜色叠加，导出时使用染色后的离屏画布
        let renderTarget = stamp.imgObj;
        if (stamp.colorOverlayEnabled && stamp.imgObj) {
            renderTarget = createColorOverlayCanvas(stamp.imgObj, stamp.overlayColor);
        }

        if (renderTarget) {
            ctx.drawImage(renderTarget, -stamp.width / 2, -stamp.height / 2, stamp.width, stamp.height);
        }
        ctx.restore();
    }

    return offCanvas;
}

async function renderHighResPageCanvas(pageNum) {
    return renderDocPageCanvas(state.doc, pageNum, 2.0);
}

async function exportAsImage(format) {
    const canvas = await renderHighResPageCanvas(state.doc.currentPage);
    if (!canvas) {
        showToast('导出失败，请重新加载文档');
        return;
    }
    const filename = generateExportFilename(format);
    const link = document.createElement('a');
    link.download = filename;
    link.href = canvas.toDataURL(format === 'png' ? 'image/png' : 'image/jpeg', 0.95);
    link.click();
}

async function exportAsPDF() {
    const { jsPDF } = window.jspdf;
    let pdfDoc = null;

    for (let i = 1; i <= state.doc.totalPages; i++) {
        const canvas = await renderHighResPageCanvas(i);
        if (!canvas) continue;

        const imgData = canvas.toDataURL('image/jpeg', 0.92);
        const orient = canvas.width > canvas.height ? 'l' : 'p';
        
        if (pdfDoc === null) {
            pdfDoc = new jsPDF({ orientation: orient, unit: 'px', format: [canvas.width, canvas.height] });
        } else {
            pdfDoc.addPage([canvas.width, canvas.height], orient);
        }

        pdfDoc.addImage(imgData, 'JPEG', 0, 0, canvas.width, canvas.height);
    }

    if (!pdfDoc) {
        showToast('导出失败，请重新加载文档');
        return;
    }

    const filename = generateExportFilename('pdf');
    pdfDoc.save(filename);
}

// ============================================================
// 多文件导出结果弹窗：缩略图列表 / 单选多选 / 大图预览 / ZIP
// ============================================================
function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeBaseName(name) {
    return (name || '文档')
        .replace(/\.[^/.]+$/, '')
        .replace(/[\\/:*?"<>|]/g, '_') || '文档';
}

function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function triggerDownloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = filename;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function downscaleCanvas(canvas, maxW) {
    const ratio = Math.min(1, maxW / canvas.width);
    const w = Math.max(1, Math.round(canvas.width * ratio));
    const h = Math.max(1, Math.round(canvas.height * ratio));
    const small = document.createElement('canvas');
    small.width = w;
    small.height = h;
    small.getContext('2d').drawImage(canvas, 0, 0, w, h);
    return small;
}

function getPreviewPage(doc) {
    for (let i = 1; i <= doc.totalPages; i++) {
        if (getStampsForPage(doc, i).length > 0) return i;
    }
    return 1;
}

function openResultsModal() {
    resultsState.format = 'pdf';
    resultsState.generating = false;
    resultsState.items = state.docs.map(doc => ({ doc, selected: true, thumbUrl: null }));

    if (dom.resultFormatSeg) {
        dom.resultFormatSeg.querySelectorAll('button').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.format === 'pdf');
        });
    }

    renderResultsList();
    renderResultSelectionState();
    dom.modalExportResults?.classList.add('show');
    dom.modalBackdrop?.classList.add('show');
    generateResultThumbnails();
}

function renderResultsList() {
    if (!dom.resultList) return;
    dom.resultList.innerHTML = '';

    resultsState.items.forEach((item, idx) => {
        const doc = item.doc;
        const row = document.createElement('div');
        row.className = `result-item ${item.selected ? 'selected' : ''}`;
        row.dataset.index = idx;
        row.innerHTML = `
            <label class="result-check" title="选择此文件">
                <input type="checkbox" data-role="select" data-index="${idx}" ${item.selected ? 'checked' : ''}>
            </label>
            <div class="result-thumb" data-role="thumb" data-index="${idx}" title="点击预览大图">
                ${item.thumbUrl
                    ? `<img src="${item.thumbUrl}" alt="">`
                    : `<div class="result-thumb-loading"><i class="fa-solid fa-spinner fa-spin"></i></div>`}
                ${doc.totalPages > 1 ? `<span class="result-page-badge">${doc.totalPages}页</span>` : ''}
            </div>
            <div class="result-info">
                <div class="result-name" title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</div>
                <div class="result-meta">${doc.type === 'pdf' ? 'PDF' : '图片'} · ${doc.totalPages} 页</div>
            </div>
            <button class="result-download-one" data-role="download" data-index="${idx}" title="单独下载">
                <i class="fa-solid fa-download"></i>
            </button>
        `;
        dom.resultList.appendChild(row);
    });
}

function renderResultSelectionState() {
    const items = resultsState.items;
    const selectedCount = items.filter(it => it.selected).length;

    if (dom.resultCount) {
        dom.resultCount.textContent = `已选 ${selectedCount} 份`;
    }
    if (dom.checkAllResults) {
        dom.checkAllResults.checked = items.length > 0 && selectedCount === items.length;
        dom.checkAllResults.indeterminate = selectedCount > 0 && selectedCount < items.length;
    }
    if (dom.resultList) {
        dom.resultList.querySelectorAll('.result-item').forEach(row => {
            const idx = Number(row.dataset.index);
            const selected = !!items[idx]?.selected;
            row.classList.toggle('selected', selected);
            const checkbox = row.querySelector('[data-role="select"]');
            if (checkbox) checkbox.checked = selected;
        });
    }
}

async function generateResultThumbnails() {
    for (let i = 0; i < resultsState.items.length; i++) {
        const item = resultsState.items[i];
        const doc = item.doc;
        const pageNum = getPreviewPage(doc);
        try {
            const canvas = await renderDocPageCanvas(doc, pageNum, 0.9);
            if (canvas) {
                item.thumbUrl = downscaleCanvas(canvas, 320).toDataURL('image/jpeg', 0.82);
            }
        } catch (e) {
            console.warn('缩略图生成失败', e);
        }
        const thumbEl = dom.resultList?.querySelector(`.result-thumb[data-index="${i}"]`);
        if (thumbEl) {
            thumbEl.innerHTML = item.thumbUrl
                ? `<img src="${item.thumbUrl}" alt="">`
                : `<div class="result-thumb-loading"><i class="fa-regular fa-file"></i></div>`;
        }
    }
}

function closeResultsModal() {
    dom.modalExportResults?.classList.remove('show');
    dom.resultPreviewOverlay?.classList.remove('show');
    dom.modalBackdrop?.classList.remove('show');
}

// --- 大图预览 ---
function openResultPreview(index, pageNum) {
    const item = resultsState.items[index];
    if (!item) return;
    resultsState.preview = { index, pageNum: pageNum || 1 };
    if (dom.resultPreviewTitle) dom.resultPreviewTitle.textContent = item.doc.name;
    dom.resultPreviewOverlay?.classList.add('show');
    renderPreviewPage();
}

async function renderPreviewPage() {
    const { index, pageNum } = resultsState.preview;
    const item = resultsState.items[index];
    if (!item) return;
    const doc = item.doc;

    if (dom.resultPreviewPage) dom.resultPreviewPage.textContent = `${pageNum}/${doc.totalPages}`;
    if (dom.btnPrevPreview) dom.btnPrevPreview.disabled = pageNum <= 1;
    if (dom.btnNextPreview) dom.btnNextPreview.disabled = pageNum >= doc.totalPages;
    if (dom.resultPreviewImg) dom.resultPreviewImg.style.opacity = '0.35';

    try {
        const canvas = await renderDocPageCanvas(doc, pageNum, doc.type === 'pdf' ? 1.6 : 2.0);
        if (canvas && dom.resultPreviewImg) {
            dom.resultPreviewImg.src = canvas.toDataURL('image/jpeg', 0.95);
        }
    } catch (e) {
        showToast('预览生成失败，请重试');
    } finally {
        if (dom.resultPreviewImg) dom.resultPreviewImg.style.opacity = '1';
    }
}

function changePreviewPage(delta) {
    const { index, pageNum } = resultsState.preview;
    const doc = resultsState.items[index]?.doc;
    if (!doc) return;
    const next = pageNum + delta;
    if (next < 1 || next > doc.totalPages) return;
    resultsState.preview.pageNum = next;
    renderPreviewPage();
}

function closeResultPreview() {
    dom.resultPreviewOverlay?.classList.remove('show');
}

// --- 生成导出文件（不直接下载） ---
async function buildDocExportFiles(doc, format) {
    const base = sanitizeBaseName(doc.name);
    const files = [];

    if (format === 'pdf') {
        const { jsPDF } = window.jspdf;
        let pdfDoc = null;

        for (let i = 1; i <= doc.totalPages; i++) {
            const canvas = await renderDocPageCanvas(doc, i, 2.0);
            if (!canvas) continue;

            const imgData = canvas.toDataURL('image/jpeg', 0.92);
            const orient = canvas.width > canvas.height ? 'l' : 'p';

            if (pdfDoc === null) {
                pdfDoc = new jsPDF({ orientation: orient, unit: 'px', format: [canvas.width, canvas.height] });
            } else {
                pdfDoc.addPage([canvas.width, canvas.height], orient);
            }
            pdfDoc.addImage(imgData, 'JPEG', 0, 0, canvas.width, canvas.height);
        }

        if (pdfDoc) {
            files.push({ name: `${base}.pdf`, blob: pdfDoc.output('blob') });
        }
        return files;
    }

    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const ext = format === 'png' ? 'png' : 'jpg';

    for (let i = 1; i <= doc.totalPages; i++) {
        const canvas = await renderDocPageCanvas(doc, i, 2.0);
        if (!canvas) continue;
        const blob = await canvasToBlob(canvas, mime, 0.95);
        if (!blob) continue;
        const suffix = doc.totalPages > 1 ? `_第${i}页` : '';
        files.push({ name: `${base}${suffix}.${ext}`, blob });
    }
    return files;
}

async function downloadResultItem(index) {
    const item = resultsState.items[index];
    if (!item) return;

    showToast(`正在生成：${item.doc.name}`);
    try {
        const files = await buildDocExportFiles(item.doc, resultsState.format);
        if (!files.length) {
            showToast('导出失败，请重试');
            return;
        }
        for (let i = 0; i < files.length; i++) {
            triggerDownloadBlob(files[i].blob, files[i].name);
            if (files.length > 1) await new Promise(r => setTimeout(r, 300));
        }
        showToast('下载已开始');
    } catch (e) {
        console.error(e);
        showToast('导出失败，请重试');
    }
}

async function downloadSelectedResults() {
    const selected = resultsState.items.filter(item => item.selected);
    if (!selected.length) {
        showToast('请先选择要下载的文件');
        return;
    }
    if (resultsState.generating) return;

    const btn = dom.btnDownloadSelected;
    const originalHtml = btn ? btn.innerHTML : '';
    resultsState.generating = true;
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 正在生成...';
    }

    try {
        if (!window.JSZip) {
            // 兜底：逐个下载
            for (let i = 0; i < selected.length; i++) {
                const idx = resultsState.items.indexOf(selected[i]);
                await downloadResultItem(idx);
            }
            return;
        }

        const zip = new JSZip();
        const usedNames = new Set();

        for (let i = 0; i < selected.length; i++) {
            const item = selected[i];
            showToast(`正在打包 ${i + 1}/${selected.length}：${item.doc.name}`);
            const files = await buildDocExportFiles(item.doc, resultsState.format);
            files.forEach(f => {
                let name = f.name;
                let n = 1;
                while (usedNames.has(name)) {
                    name = f.name.replace(/(\.[^.]+)$/, `_${n++}$1`);
                }
                usedNames.add(name);
                zip.file(name, f.blob);
            });
        }

        const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
        triggerDownloadBlob(zipBlob, `已盖章文档_${dateStr}.zip`);
        showToast('批量打包下载完成');
    } catch (e) {
        console.error(e);
        showToast('打包失败，请重试');
    } finally {
        resultsState.generating = false;
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHtml;
        }
    }
}