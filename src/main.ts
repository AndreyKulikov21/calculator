import './style.css';
import { Font } from 'opentype.js';
import { buildTextContours, loadFontFromFile, loadFontFromUrl } from './fontGeometry';
import { placeLedsForSign, recommendProfileDepthMm } from './ledPlacer';
import { calculateBomSummary } from './calculator';
import { FRAME_RAL_PALETTE, ORACAL_641_PALETTE, ORACAL_8500_PALETTE, OracalColor } from './oracalPalettes';
import { SignViewport3D } from './scene3d';
import { ProfileDepthMm, RectBounds, SignConfig } from './types';
import { buildVectorContours, loadVectorFile, ParsedVectorData } from './vectorLoader';
import {
  AdminPriceBreakdown,
  fetchSignPriceQuote,
  formatRub,
  getActivePricingEndpoint,
  getStoredAdminPin,
  setCustomPricingEndpoint,
  setStoredAdminPin,
} from './pricingService';

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const sourceModeTabs = $<HTMLDivElement>('sourceModeTabs');
const textModePanel = $<HTMLDivElement>('textModePanel');
const vectorModePanel = $<HTMLDivElement>('vectorModePanel');

const textInput = $<HTMLTextAreaElement>('textInput');
const presetFontSelect = $<HTMLSelectElement>('presetFontSelect');
const fontFileInput = $<HTMLInputElement>('fontFileInput');
const fontFileName = $<HTMLSpanElement>('fontFileName');

const vectorFileInput = $<HTMLInputElement>('vectorFileInput');
const vectorFileName = $<HTMLSpanElement>('vectorFileName');
const vectorMetaCard = $<HTMLDivElement>('vectorMetaCard');
const vectorShapeCount = $<HTMLElement>('vectorShapeCount');
const vectorNativeSize = $<HTMLElement>('vectorNativeSize');
const vectorMinTape = $<HTMLElement>('vectorMinTape');
const vectorMinMod = $<HTMLElement>('vectorMinMod');
const vectorFitButtons = $<HTMLDivElement>('vectorFitButtons');
const fitNativeBtn = $<HTMLButtonElement>('fitNativeBtn');
const fitTapeBtn = $<HTMLButtonElement>('fitTapeBtn');
const fitModBtn = $<HTMLButtonElement>('fitModBtn');

const heightLabelTitle = $<HTMLElement>('heightLabelTitle');
const heightInput = $<HTMLInputElement>('heightInput');
const heightValue = $<HTMLElement>('heightValue');
const depthInput = $<HTMLInputElement>('depthInput');
const depthValue = $<HTMLElement>('depthValue');
const autoProfileToggle = $<HTMLInputElement>('autoProfileToggle');
const thinWarning = $<HTMLDivElement>('thinWarning');

const stepReadout = $<HTMLElement>('stepReadout');
const wireWarning = $<HTMLDivElement>('wireWarning');

const faceSwatches = $<HTMLDivElement>('faceSwatches');
const sideSwatches = $<HTMLDivElement>('sideSwatches');
const frameSwatches = $<HTMLDivElement>('frameSwatches');
const faceColorLabel = $<HTMLElement>('faceColorLabel');
const sideColorLabel = $<HTMLElement>('sideColorLabel');
const frameColorLabel = $<HTMLElement>('frameColorLabel');

const xrayInput = $<HTMLInputElement>('xrayInput');
const xrayValue = $<HTMLElement>('xrayValue');
const explodeInput = $<HTMLInputElement>('explodeInput');
const explodeValue = $<HTMLElement>('explodeValue');
const ledsVisibleToggle = $<HTMLInputElement>('ledsVisibleToggle');
const frameToggle = $<HTMLInputElement>('frameToggle');
const ledsOnToggle = $<HTMLInputElement>('ledsOnToggle');
const wiresToggle = $<HTMLInputElement>('wiresToggle');

const kpiLeds = $<HTMLElement>('kpiLeds');
const kpiTape = $<HTMLElement>('kpiTape');
const kpiPower = $<HTMLElement>('kpiPower');
const kpiPsu = $<HTMLElement>('kpiPsu');
const totalPriceValue = $<HTMLElement>('totalPriceValue');
const totalPriceSub = $<HTMLElement>('totalPriceSub');
const bomList = $<HTMLDivElement>('bomList');
const letterBreakdown = $<HTMLDivElement>('letterBreakdown');

const adminPricingPanel = $<HTMLElement>('adminPricingPanel');
const adminEndpointInput = $<HTMLInputElement>('adminEndpointInput');
const adminPinInput = $<HTMLInputElement>('adminPinInput');
const adminSaveBtn = $<HTMLButtonElement>('adminSaveBtn');
const adminResetBtn = $<HTMLButtonElement>('adminResetBtn');
const adminStatusText = $<HTMLDivElement>('adminStatusText');
const adminBreakdownBox = $<HTMLDivElement>('adminBreakdownBox');

const statusBadge = $<HTMLDivElement>('statusBadge');
const explodeBtn = $<HTMLButtonElement>('explodeBtn');
const explodeLegend = $<HTMLDivElement>('explodeLegend');
const resetCamBtn = $<HTMLButtonElement>('resetCamBtn');
const frontCamBtn = $<HTMLButtonElement>('frontCamBtn');
const canvasHost = $<HTMLDivElement>('canvasHost');

const viewport = new SignViewport3D(canvasHost);
let activeFont: Font | null = null;
let activeVector: ParsedVectorData | null = null;
let sourceMode: 'text' | 'vector' = 'text';
let forceVectorTapeMode = false;

let lastBounds: RectBounds = { minX: -200, minY: 0, maxX: 200, maxY: 350 };
let lastBom: ReturnType<typeof calculateBomSummary> | null = null;
let rebuildTimer: number | null = null;
let priceTimer: number | null = null;
let priceAbort: AbortController | null = null;

let selectedFaceOracal: OracalColor = ORACAL_8500_PALETTE[0]; // 010 Белый
let selectedSideOracal: OracalColor = ORACAL_641_PALETTE[0]; // 070 Чёрный
let selectedFrameRal: OracalColor = FRAME_RAL_PALETTE[0]; // 7024 Графитовый серый

function renderSwatchPalette(
  container: HTMLDivElement,
  palette: OracalColor[],
  selected: OracalColor,
  onSelect: (c: OracalColor) => void,
  prefix = 'ORACAL'
) {
  container.innerHTML = '';
  for (const c of palette) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `swatch${c.code === selected.code ? ' active' : ''}`;
    btn.style.backgroundColor = c.hex;
    btn.title = `${prefix} ${c.code} — ${c.name}`;
    btn.addEventListener('click', () => {
      onSelect(c);
      renderSwatchPalette(container, palette, c, onSelect, prefix);
      rebuildAll(false);
    });
    container.appendChild(btn);
  }
}

function setSourceMode(mode: 'text' | 'vector') {
  sourceMode = mode;
  sourceModeTabs.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  textModePanel.classList.toggle('hidden', mode !== 'text');
  vectorModePanel.classList.toggle('hidden', mode !== 'vector');
  heightLabelTitle.textContent =
    mode === 'vector' ? 'Высота макета (кратно 5 мм)' : 'Высота букв (кратно 5 мм)';

  if (mode === 'vector') {
    heightInput.min = '50';
    heightInput.max = '2000';
  } else {
    forceVectorTapeMode = false;
    heightInput.min = '100';
    heightInput.max = '1200';
    if (Number(heightInput.value) < 100) heightInput.value = '100';
    if (Number(heightInput.value) > 1200) heightInput.value = '1200';
  }
}

function resolveProfileDepth(heightMm: number): ProfileDepthMm {
  if (autoProfileToggle.checked) {
    const rec = recommendProfileDepthMm(heightMm);
    depthInput.value = String(rec);
    return rec;
  }
  return Number(depthInput.value) as ProfileDepthMm;
}

function readConfig(): SignConfig {
  const heightMm = Number(heightInput.value);
  const depthMm = resolveProfileDepth(heightMm);
  return {
    text: textInput.value,
    heightMm,
    autoProfile: autoProfileToggle.checked,
    depthMm,
    faceColor: selectedFaceOracal.hex,
    sideColor: selectedSideOracal.hex,
    frameColor: selectedFrameRal.hex,
    xrayOpacity: Number(xrayInput.value),
    explodePct: Number(explodeInput.value),
    ledsOn: ledsOnToggle.checked,
    showLedsAndTape: ledsVisibleToggle.checked,
    showWires: wiresToggle.checked,
    showFrame: frameToggle.checked,
  };
}

function updateLabels(cfg: SignConfig) {
  heightValue.textContent = `${cfg.heightMm} мм`;
  depthValue.textContent = cfg.autoProfile ? `${cfg.depthMm} мм (Авто)` : `${cfg.depthMm} мм`;
  faceColorLabel.textContent = `${selectedFaceOracal.code} ${selectedFaceOracal.name}`;
  sideColorLabel.textContent = `${selectedSideOracal.code} ${selectedSideOracal.name}`;
  frameColorLabel.textContent = `${selectedFrameRal.code} ${selectedFrameRal.name}`;
  xrayValue.textContent = `${cfg.xrayOpacity}%`;
  explodeValue.textContent = `${cfg.explodePct}%`;
  explodeBtn.classList.toggle('active', cfg.explodePct > 0);
  explodeLegend.classList.toggle('hidden', cfg.explodePct <= 0);
}

function rebuildAll(fitCameraAfter = false) {
  const cfg = readConfig();
  updateLabels(cfg);

  if (sourceMode === 'vector') {
    if (!activeVector) {
      statusBadge.textContent = 'Загрузите векторный файл (.svg или .dxf)';
      return;
    }
  } else if (!activeFont) {
    return;
  }

  const t0 = performance.now();
  const contourData =
    sourceMode === 'vector' && activeVector
      ? buildVectorContours(activeVector, cfg.heightMm)
      : buildTextContours(activeFont!, cfg.text, cfg.heightMm);

  const { letters, totalBounds } = contourData;
  lastBounds = totalBounds;

  const isVectorMode = sourceMode === 'vector';
  const isForceTape = isVectorMode && forceVectorTapeMode && cfg.depthMm === 30;
  const { spacing, perLetter } = placeLedsForSign(
    letters,
    cfg.depthMm,
    cfg.heightMm,
    isForceTape,
    isVectorMode
  );

  const bom = calculateBomSummary(
    letters,
    perLetter,
    totalBounds,
    cfg.heightMm,
    cfg.depthMm,
    cfg.showFrame,
    isForceTape,
    isVectorMode
  );
  viewport.rebuildSign(letters, perLetter, totalBounds, cfg);

  if (fitCameraAfter) {
    viewport.fitCamera(totalBounds, cfg.depthMm, false, cfg.explodePct > 0);
  }

  const elapsed = (performance.now() - t0).toFixed(1);
  statusBadge.textContent = `Габарит: ${(bom.signWidthMm / 10).toFixed(1)} × ${(bom.signHeightMm / 10).toFixed(1)} см • Профиль ${cfg.depthMm} мм • ${elapsed} мс`;

  const isTapeOnly = isForceTape || (cfg.depthMm === 30 && cfg.heightMm <= 150);
  const hasTape = bom.tapeLengthM > 0.005;
  const hasModules = bom.totalLeds > 0;

  if (isTapeOnly) {
    stepReadout.textContent = 'Лента 12 мм (шаг 8 мм, по центру)';
  } else if (hasTape && hasModules) {
    stepReadout.textContent = `Ø ${spacing.chainStepMm.toFixed(1).replace(/\.0$/, '')} мм + лента 12 мм (узкие)`;
  } else if (hasTape && !hasModules) {
    stepReadout.textContent = 'Лента 12 мм (узкие элементы < 17.5 мм)';
  } else {
    stepReadout.textContent = `Ø ${spacing.chainStepMm.toFixed(1).replace(/\.0$/, '')} мм (зазор ${spacing.gapMm.toFixed(1).replace(/\.0$/, '')} мм)`;
  }

  if (bom.tooThinLetters.length > 0) {
    const minW = Math.min(...bom.tooThinLetters.map((t) => t.minWidthMm));
    const lettersStr = bom.tooThinLetters
      .map((t) => `«${t.char}» (${t.minWidthMm.toFixed(1)} мм)`)
      .join(', ');
    const targetFixHeight =
      isVectorMode && activeVector
        ? isTapeOnly
          ? activeVector.minHeightForTapeMm
          : activeVector.minHeightForTapeMm
        : bom.recommendedMinHeightMm
          ? Math.ceil(bom.recommendedMinHeightMm / 5) * 5
          : null;

    const recStr = targetFixHeight
      ? ` Увеличьте высоту минимум до ${targetFixHeight} мм${sourceMode === 'text' ? ' или выберите более жирный шрифт' : ''}.`
      : '';

    const msg =
      isTapeOnly || isVectorMode
        ? `Внимание: элементы уже 13.2 мм (не влезет лента 12 мм + профиль 2×0.6 мм): ${lettersStr}. Минимум: ${minW.toFixed(1)} мм.${recStr}`
        : `Внимание: элементы уже 17.2 мм (не влезет модуль Nova 1W 16 мм + профиль 2×0.6 мм): ${lettersStr}. Минимум: ${minW.toFixed(1)} мм.${recStr}${cfg.depthMm === 30 ? ' (Либо уменьшите высоту ≤ 150 мм под ленту 12 мм).' : ' (Либо профиль 30 мм под ленту 12 мм).'}`;

    thinWarning.innerHTML = '';
    const textNode = document.createElement('div');
    textNode.textContent = msg;
    thinWarning.appendChild(textNode);

    if (targetFixHeight) {
      const fixBtn = document.createElement('button');
      fixBtn.type = 'button';
      fixBtn.className = 'inline-fix-btn';
      fixBtn.textContent = `Установить мин. размер (${targetFixHeight} мм)`;
      fixBtn.addEventListener('click', () => {
        if (targetFixHeight > Number(heightInput.max)) {
          heightInput.max = String(Math.ceil(targetFixHeight / 100) * 100);
        }
        heightInput.value = String(targetFixHeight);
        rebuildAll(true);
      });
      thinWarning.appendChild(fixBtn);
    }

    thinWarning.classList.remove('hidden');
  } else {
    thinWarning.classList.add('hidden');
  }

  if (bom.longJumpsTotal > 0) {
    wireWarning.textContent = `Переходов длиннее штатного провода (100 мм): ${bom.longJumpsTotal} (отмечены оранжевым — потребуется удлинение).`;
    wireWarning.classList.remove('hidden');
  } else {
    wireWarning.classList.add('hidden');
  }

  kpiLeds.textContent = `${bom.totalLeds} шт`;
  kpiTape.textContent = `${bom.tapeLengthM.toFixed(2)} м`;
  kpiPower.textContent = `${bom.totalPowerW.toFixed(1)} → ${bom.requiredPowerWithReserveW.toFixed(1)} Вт`;
  kpiPsu.textContent = bom.psuRecommendation;

  const frameText = bom.frameEnabled
    ? `${bom.frameLengthM} м (факт ${bom.frameRawLengthM.toFixed(2)} м)`
    : 'Выкл (0 м)';

  const lightRows: string[] = [];
  if (hasModules || !isTapeOnly) {
    lightRows.push(
      `<div class="bom-row"><span>Модули Nova 1W:</span><b>${bom.totalLeds} шт (${bom.modulesPowerW.toFixed(1)} Вт)</b></div>`
    );
  }
  if (hasTape || isTapeOnly) {
    lightRows.push(
      `<div class="bom-row"><span>Лента 12 мм (узкие/≤150):</span><b>${bom.tapeLengthM.toFixed(2)} м (${bom.tapePowerW.toFixed(1)} Вт)</b></div>`
    );
  }

  bomList.innerHTML = `
    ${lightRows.join('')}
    <div class="bom-row"><span>Акрил (ORACAL 8500 ${selectedFaceOracal.code}):</span><b>${bom.acrylicAreaM2.toFixed(3)} м² (~${bom.liquidAcrylicKg.toFixed(2)} кг)</b></div>
    <div class="bom-row"><span>Задник ПВХ 5 мм (серый):</span><b>${bom.pvcAreaM2.toFixed(3)} м²</b></div>
    <div class="bom-row"><span>Профиль ${bom.profileDepthMm}×0.6 мм (ORACAL 641 ${selectedSideOracal.code}, кратно 1 м):</span><b>${bom.profileLengthM} м (факт ${bom.profileRawLengthM.toFixed(2)} м)</b></div>
    <div class="bom-row"><span>Металлорама 20×20 мм (RAL ${selectedFrameRal.code}, кратно 1 м):</span><b>${frameText}</b></div>
    <div class="bom-row"><span>Формула БП (Вт × 1.3):</span><b>${bom.requiredPowerWithReserveW.toFixed(1)} Вт (итог БП: ${bom.psuTotalCapacityW} Вт)</b></div>
  `;

  letterBreakdown.innerHTML = bom.perLetter
    .map((item) => {
      const parts: string[] = [];
      if (item.ledsCount > 0) parts.push(`${item.ledsCount} шт`);
      if (item.tapeM > 0.01) parts.push(`лента ${item.tapeM.toFixed(2)}м`);
      if (parts.length === 0) parts.push('0 шт');
      const warn = item.tooThin ? ' ⚠' : '';
      return `<span class="letter-chip${item.tooThin ? ' thin' : ''}">${item.char}: <b>${parts.join(' + ')}</b> (${item.powerW.toFixed(1)} Вт)${warn}</span>`;
    })
    .join('');

  lastBom = bom;
  schedulePriceQuote(bom);
}

function isAdminModeActive(): boolean {
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  return hash.includes('admin') || params.has('admin');
}

function syncAdminPanelVisibility() {
  const active = isAdminModeActive();
  adminPricingPanel.classList.toggle('hidden', !active);
  if (active) {
    adminEndpointInput.value = getActivePricingEndpoint();
    adminPinInput.value = getStoredAdminPin();
  }
}

function renderAdminBreakdown(b?: AdminPriceBreakdown, authorized?: boolean) {
  if (!isAdminModeActive()) return;
  if (authorized === false) {
    adminStatusText.textContent = 'Неверный PIN-код администратора (прайс защищён).';
    adminBreakdownBox.classList.add('hidden');
    adminBreakdownBox.innerHTML = '';
    return;
  }
  if (!b) {
    adminBreakdownBox.classList.add('hidden');
    adminBreakdownBox.innerHTML = '';
    return;
  }

  adminStatusText.textContent = 'Доступ администратора подтверждён.';
  const rows = b.items
    .map((it) => `<div class="bom-row"><span>${it.label}:</span><b>${formatRub(it.cost)}</b></div>`)
    .join('');
  adminBreakdownBox.innerHTML = `
    ${rows}
    <div class="bom-row"><span>Материалы итого:</span><b>${formatRub(b.materialsTotal)}</b></div>
    <div class="bom-row"><span>Работа (фикс + %):</span><b>${formatRub(b.laborTotal)}</b></div>
    <div class="bom-row"><span>Коэф. наценки:</span><b>× ${b.markupMultiplier}</b></div>
    <div class="bom-row"><span>Мин. заказ:</span><b>${formatRub(b.minOrderPrice)}</b></div>
    <div class="bom-row total"><span>Итог для клиента:</span><b>${formatRub(b.totalPriceRub)}</b></div>
  `;
  adminBreakdownBox.classList.remove('hidden');
}

function schedulePriceQuote(bom: ReturnType<typeof calculateBomSummary>, immediate = false) {
  if (priceTimer !== null) {
    window.clearTimeout(priceTimer);
    priceTimer = null;
  }

  const endpoint = getActivePricingEndpoint();
  if (!endpoint) {
    totalPriceValue.textContent = 'По запросу';
    totalPriceSub.textContent = 'Итоговый расчёт стоимости после подключения прайса';
    if (isAdminModeActive()) {
      adminStatusText.textContent = 'Вставьте URL Google Apps Script выше и нажмите «Применить».';
      adminBreakdownBox.classList.add('hidden');
    }
    return;
  }

  totalPriceSub.textContent = 'Обновляем стоимость по прайсу…';

  const runFetch = async () => {
    if (priceAbort) priceAbort.abort();
    priceAbort = new AbortController();
    const adminPin = isAdminModeActive() ? getStoredAdminPin() : '';
    try {
      const resp = await fetchSignPriceQuote(bom, adminPin, priceAbort.signal);
      if (!resp.ok || resp.totalPriceRub === undefined) {
        totalPriceValue.textContent = 'По запросу';
        totalPriceSub.textContent = resp.error ? `Ошибка прайса: ${resp.error}` : 'Прайс временно недоступен';
        return;
      }
      totalPriceValue.textContent = formatRub(resp.totalPriceRub);
      totalPriceSub.textContent = 'С учётом материалов, сборки и наценки';
      renderAdminBreakdown(resp.breakdown, resp.adminAuthorized);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      totalPriceValue.textContent = 'По запросу';
      totalPriceSub.textContent = 'Не удалось получить расчёт стоимости';
      if (isAdminModeActive()) {
        adminStatusText.textContent = `Ошибка запроса к Apps Script: ${(err as Error).message}`;
      }
    }
  };

  if (immediate) {
    void runFetch();
  } else {
    priceTimer = window.setTimeout(() => void runFetch(), 220);
  }
}

function scheduleRebuild(fitCamera = false) {
  const cfg = readConfig();
  updateLabels(cfg);
  if (rebuildTimer !== null) window.clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(() => rebuildAll(fitCamera), 45);
}

function updateVisualsOnly() {
  const cfg = readConfig();
  updateLabels(cfg);
  viewport.applyVisualSettings(cfg);
}

async function handleFontFile(file: File) {
  try {
    statusBadge.textContent = `Загрузка шрифта ${file.name}…`;
    activeFont = await loadFontFromFile(file);
    fontFileName.textContent = file.name;
    setSourceMode('text');
    rebuildAll(true);
  } catch (err) {
    statusBadge.textContent = `Ошибка шрифта: ${(err as Error).message}`;
  }
}

async function handleVectorFile(file: File) {
  try {
    statusBadge.textContent = `Обработка вектора ${file.name}…`;
    const parsed = await loadVectorFile(file);
    activeVector = parsed;
    vectorFileName.textContent = file.name;
    vectorShapeCount.textContent = `${parsed.rawShapes.length} (${parsed.format.toUpperCase()})`;
    vectorNativeSize.textContent = `${Math.round(parsed.nativeWidthMm)} × ${Math.round(parsed.nativeHeightMm)} мм`;
    vectorMinTape.textContent = `${parsed.minHeightForTapeMm} мм`;
    vectorMinMod.textContent = `${parsed.minHeightForModuleMm} мм`;
    vectorMetaCard.classList.remove('hidden');
    vectorFitButtons.classList.remove('hidden');

    setSourceMode('vector');
    const nativeH = Math.max(50, Math.round(parsed.nativeHeightMm / 5) * 5);
    const maxNeed = Math.max(2000, parsed.minHeightForModuleMm + 200, nativeH + 200);
    heightInput.max = String(maxNeed);
    // Open at native physical height when reasonable (50..2500 mm), otherwise min tape height
    if (nativeH >= 50 && nativeH <= 2500) {
      heightInput.value = String(nativeH);
    } else if (Number(heightInput.value) < parsed.minHeightForTapeMm) {
      heightInput.value = String(parsed.minHeightForTapeMm);
    }
    forceVectorTapeMode = false;
    rebuildAll(true);
  } catch (err) {
    statusBadge.textContent = `Ошибка вектора: ${(err as Error).message}`;
  }
}

async function init() {
  syncAdminPanelVisibility();
  renderSwatchPalette(faceSwatches, ORACAL_8500_PALETTE, selectedFaceOracal, (c) => {
    selectedFaceOracal = c;
  });
  renderSwatchPalette(sideSwatches, ORACAL_641_PALETTE, selectedSideOracal, (c) => {
    selectedSideOracal = c;
  });
  renderSwatchPalette(
    frameSwatches,
    FRAME_RAL_PALETTE,
    selectedFrameRal,
    (c) => {
      selectedFrameRal = c;
    },
    'RAL'
  );

  try {
    statusBadge.textContent = 'Загрузка 3D-модели Nova 1W и шрифта…';
    const [, font] = await Promise.all([
      viewport.loadLedModels(),
      loadFontFromUrl(presetFontSelect.value),
    ]);
    activeFont = font;
    rebuildAll(true);
  } catch (err) {
    statusBadge.textContent = `Ошибка инициализации: ${(err as Error).message}`;
    console.error(err);
  }
}

sourceModeTabs.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-mode]') as HTMLButtonElement | null;
  if (!btn) return;
  const mode = btn.dataset.mode === 'vector' ? 'vector' : 'text';
  setSourceMode(mode);
  rebuildAll(true);
});

fitNativeBtn.addEventListener('click', () => {
  if (!activeVector) return;
  const targetH = Math.max(50, Math.round(activeVector.nativeHeightMm / 5) * 5);
  if (targetH > Number(heightInput.max)) {
    heightInput.max = String(Math.ceil(targetH / 100) * 100);
  }
  heightInput.value = String(targetH);
  forceVectorTapeMode = false;
  rebuildAll(true);
});

fitTapeBtn.addEventListener('click', () => {
  if (!activeVector) return;
  const targetH = activeVector.minHeightForTapeMm;
  if (targetH > Number(heightInput.max)) {
    heightInput.max = String(Math.ceil(targetH / 100) * 100);
  }
  heightInput.value = String(targetH);
  autoProfileToggle.checked = false;
  depthInput.value = '30';
  forceVectorTapeMode = true;
  rebuildAll(true);
});

fitModBtn.addEventListener('click', () => {
  if (!activeVector) return;
  const targetH = activeVector.minHeightForModuleMm;
  if (targetH > Number(heightInput.max)) {
    heightInput.max = String(Math.ceil(targetH / 100) * 100);
  }
  heightInput.value = String(targetH);
  forceVectorTapeMode = false;
  if (Number(depthInput.value) === 30 && targetH <= 150) {
    autoProfileToggle.checked = false;
    depthInput.value = '40';
  }
  rebuildAll(true);
});

textInput.addEventListener('input', () => scheduleRebuild(true));
heightInput.addEventListener('input', () => {
  if (sourceMode === 'vector' && Number(heightInput.value) > 150 && Number(depthInput.value) !== 30) {
    forceVectorTapeMode = false;
  }
  scheduleRebuild(true);
});

depthInput.addEventListener('input', () => {
  autoProfileToggle.checked = false;
  if (Number(depthInput.value) !== 30) {
    forceVectorTapeMode = false;
  }
  scheduleRebuild(false);
});

autoProfileToggle.addEventListener('change', () => {
  forceVectorTapeMode = false;
  rebuildAll(false);
});

frameToggle.addEventListener('change', () => {
  rebuildAll(false);
});

xrayInput.addEventListener('input', updateVisualsOnly);
explodeInput.addEventListener('input', updateVisualsOnly);
ledsVisibleToggle.addEventListener('change', updateVisualsOnly);
ledsOnToggle.addEventListener('change', updateVisualsOnly);
wiresToggle.addEventListener('change', updateVisualsOnly);

presetFontSelect.addEventListener('change', async () => {
  try {
    statusBadge.textContent = 'Загрузка шрифта…';
    activeFont = await loadFontFromUrl(presetFontSelect.value);
    fontFileName.textContent = 'Загрузить файл…';
    rebuildAll(true);
  } catch (err) {
    statusBadge.textContent = `Ошибка шрифта: ${(err as Error).message}`;
  }
});

fontFileInput.addEventListener('change', () => {
  const file = fontFileInput.files?.[0];
  if (file) handleFontFile(file);
});

vectorFileInput.addEventListener('change', () => {
  const file = vectorFileInput.files?.[0];
  if (file) handleVectorFile(file);
});

canvasHost.addEventListener('dragover', (e) => {
  e.preventDefault();
});

canvasHost.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  if (/\.(ttf|otf|woff)$/i.test(file.name)) {
    handleFontFile(file);
  } else if (/\.(svg|dxf)$/i.test(file.name)) {
    handleVectorFile(file);
  }
});

explodeBtn.addEventListener('click', () => {
  const nextPct = Number(explodeInput.value) > 0 ? 0 : 100;
  explodeInput.value = String(nextPct);
  updateVisualsOnly();
  viewport.fitCamera(
    lastBounds,
    resolveProfileDepth(Number(heightInput.value)),
    false,
    nextPct > 0
  );
});

resetCamBtn.addEventListener('click', () => {
  viewport.fitCamera(
    lastBounds,
    resolveProfileDepth(Number(heightInput.value)),
    false,
    Number(explodeInput.value) > 0
  );
});

frontCamBtn.addEventListener('click', () => {
  viewport.fitCamera(lastBounds, resolveProfileDepth(Number(heightInput.value)), true, false);
});

window.addEventListener('hashchange', () => {
  syncAdminPanelVisibility();
  if (lastBom) schedulePriceQuote(lastBom, true);
});

adminSaveBtn.addEventListener('click', () => {
  setCustomPricingEndpoint(adminEndpointInput.value);
  setStoredAdminPin(adminPinInput.value);
  adminStatusText.textContent = 'Параметры сохранены, пересчитываем…';
  if (lastBom) schedulePriceQuote(lastBom, true);
});

adminResetBtn.addEventListener('click', () => {
  setCustomPricingEndpoint('');
  setStoredAdminPin('');
  adminEndpointInput.value = getActivePricingEndpoint();
  adminPinInput.value = '';
  adminBreakdownBox.classList.add('hidden');
  adminStatusText.textContent = 'Локальные настройки сброшены.';
  if (lastBom) schedulePriceQuote(lastBom, true);
});

init();
