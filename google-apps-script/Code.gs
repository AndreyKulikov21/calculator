/**
 * Google Apps Script для расчёта стоимости вывески по закрытой Google Таблице.
 *
 * БЫСТРАЯ НАСТРОЙКА:
 * 1. Создайте пустую таблицу: https://sheets.new
 * 2. Меню: Расширения -> Apps Script.
 * 3. Вставьте этот код вместо содержимого файла Code.gs и сохраните (Ctrl+S).
 * 4. В верхнем списке функций выберите `setupPriceSheet` и нажмите "Выполнить"
 *    (разрешите доступ скрипту к вашей таблице). На листе "Прайс" появится готовая таблица цен!
 * 5. Отредактируйте цены прямо в таблице "Прайс" (колонка D).
 * 6. Нажмите "Начать развёртывание" -> "Новое развёртывание" -> Тип: "Веб-приложение":
 *    - Запуск от имени: "Меня" (ваш аккаунт Google)
 *    - У кого есть доступ: "Все" (таблица остаётся закрытой, доступ только к расчёту итога!)
 * 7. Скопируйте URL веб-приложения (.../exec) и вставьте в проект.
 */

var PRICE_SHEET_NAME = 'Прайс';

function setupPriceSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(PRICE_SHEET_NAME);
  if (!sheet) {
    var first = ss.getSheets()[0];
    if (first && first.getLastRow() === 0) {
      first.setName(PRICE_SHEET_NAME);
      sheet = first;
    } else {
      sheet = ss.insertSheet(PRICE_SHEET_NAME);
    }
  }

  var existing = sheet.getLastRow();
  if (existing > 1) {
    Logger.log('Лист "' + PRICE_SHEET_NAME + '" уже заполнен (' + existing + ' строк).');
    return;
  }

  var rows = [
    ['Код (не менять)', 'Наименование позиции', 'Ед. изм.', 'Цена / Значение', 'Комментарий'],
    ['nova_1w', 'Светодиодный модуль Nova 1W', '₽ / шт', 35, 'Однодиодный модуль 1 Вт'],
    ['led_tape_12mm', 'Светодиодная лента 12 мм (шаг 8 мм)', '₽ / м', 320, 'Для узких элементов и букв ≤150 мм (борт 30)'],
    ['acrylic_oracal_m2', 'Лицевая часть (жидкий акрил + ORACAL 8500)', '₽ / м²', 4500, 'По площади заливки'],
    ['pvc_5mm_m2', 'Задник ПВХ 5 мм', '₽ / м²', 1600, 'По наружной площади букв'],
    ['profile_30_m', 'Профиль алюминиевый 30×0.6 мм + ORACAL 641', '₽ / м', 450, 'Считается кратно 1 м (округление вверх)'],
    ['profile_40_m', 'Профиль алюминиевый 40×0.6 мм + ORACAL 641', '₽ / м', 520, 'Считается кратно 1 м (округление вверх)'],
    ['profile_50_m', 'Профиль алюминиевый 50×0.6 мм + ORACAL 641', '₽ / м', 590, 'Считается кратно 1 м (округление вверх)'],
    ['profile_60_m', 'Профиль алюминиевый 60×0.6 мм + ORACAL 641', '₽ / м', 660, 'Считается кратно 1 м (округление вверх)'],
    ['frame_20x20_m', 'Металлорама профильная труба 20×20 мм', '₽ / м', 650, 'Считается кратно 1 м (если включена)'],
    ['psu_50w', 'Блок питания 12V 50 Вт', '₽ / шт', 750, ''],
    ['psu_75w', 'Блок питания 12V 75 Вт', '₽ / шт', 950, ''],
    ['psu_100w', 'Блок питания 12V 100 Вт', '₽ / шт', 1150, ''],
    ['psu_150w', 'Блок питания 12V 150 Вт', '₽ / шт', 1550, ''],
    ['psu_200w', 'Блок питания 12V 200 Вт', '₽ / шт', 1950, ''],
    ['psu_250w', 'Блок питания 12V 250 Вт', '₽ / шт', 2350, ''],
    ['labor_per_letter', 'Работа / сборка за 1 букву (элемент)', '₽ / шт', 400, 'Умножается на количество букв/контуров'],
    ['labor_percent', 'Надбавка за работу от стоимости материалов', '%', 25, 'Например: 25 = +25% к материалам'],
    ['markup_multiplier', 'Итоговый коэффициент наценки', 'коэфф.', 1.3, '1.0 = без наценки; 1.3 = +30% на всё'],
    ['min_order_price', 'Минимальная стоимость вывески', '₽', 5000, 'Итоговая цена не опустится ниже этой суммы'],
    ['round_step', 'Округление итога до (руб.)', '₽', 100, '100 = округление до сотен; 1 = до рубля'],
    ['admin_pin', 'PIN-код администратора (для #admin)', 'текст', '1234', 'Обязательно смените на свой пароль!']
  ];

  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, 5).setFontWeight('bold').setBackground('#fee2e2');
  sheet.getRange(2, 4, rows.length - 2, 1).setNumberFormat('#,##0.##');
  sheet.getRange(rows.length, 4, 1, 1).setNumberFormat('@');
  sheet.autoResizeColumns(1, 5);
}

function loadPriceMap() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(PRICE_SHEET_NAME) || ss.getSheets()[0];
  var values = sheet.getDataRange().getValues();
  var map = {};
  for (var i = 1; i < values.length; i++) {
    var key = String(values[i][0] || '').trim();
    if (!key) continue;
    map[key] = values[i][3];
  }
  return map;
}

function num(map, key, fallback) {
  var raw = map[key];
  if (raw === undefined || raw === null || raw === '') return fallback || 0;
  var n = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(/\s+/g, '').replace(',', '.'));
  return isNaN(n) ? (fallback || 0) : n;
}

function calculateSignPrice(payload) {
  var p = loadPriceMap();

  var totalLeds = Math.max(0, Number(payload.totalLeds) || 0);
  var tapeLengthM = Math.max(0, Number(payload.tapeLengthM) || 0);
  var acrylicAreaM2 = Math.max(0, Number(payload.acrylicAreaM2) || 0);
  var pvcAreaM2 = Math.max(0, Number(payload.pvcAreaM2) || 0);
  var profileDepthMm = Number(payload.profileDepthMm) || 40;
  var profileLengthM = Math.max(0, Number(payload.profileLengthM) || 0);
  var frameLengthM = payload.frameEnabled ? Math.max(0, Number(payload.frameLengthM) || 0) : 0;
  var lettersCount = Math.max(0, Number(payload.lettersCount) || 0);
  var psuList = Array.isArray(payload.psuList) ? payload.psuList : [];

  var profileKey = 'profile_' + profileDepthMm + '_m';
  var profileUnit = num(p, profileKey, num(p, 'profile_40_m', 0));

  var psuCost = 0;
  var psuBreakdown = [];
  for (var i = 0; i < psuList.length; i++) {
    var w = Number(psuList[i]) || 50;
    var psuPrice = num(p, 'psu_' + w + 'w', 0);
    psuCost += psuPrice;
    psuBreakdown.push(w + 'Вт (' + psuPrice + ' ₽)');
  }

  var items = [
    { label: 'Модули Nova 1W (' + totalLeds + ' шт)', cost: totalLeds * num(p, 'nova_1w', 0) },
    { label: 'Лента 12 мм (' + tapeLengthM.toFixed(2) + ' м)', cost: tapeLengthM * num(p, 'led_tape_12mm', 0) },
    { label: 'Жидкий акрил + ORACAL 8500 (' + acrylicAreaM2.toFixed(3) + ' м²)', cost: acrylicAreaM2 * num(p, 'acrylic_oracal_m2', 0) },
    { label: 'Задник ПВХ 5 мм (' + pvcAreaM2.toFixed(3) + ' м²)', cost: pvcAreaM2 * num(p, 'pvc_5mm_m2', 0) },
    { label: 'Профиль ' + profileDepthMm + ' мм (' + profileLengthM + ' м)', cost: profileLengthM * profileUnit },
    { label: 'Металлорама 20×20 (' + frameLengthM + ' м)', cost: frameLengthM * num(p, 'frame_20x20_m', 0) },
    { label: 'Блоки питания (' + (psuBreakdown.join(', ') || 'нет') + ')', cost: psuCost }
  ];

  var materialsTotal = 0;
  for (var j = 0; j < items.length; j++) {
    materialsTotal += items[j].cost;
  }

  var laborFixed = lettersCount * num(p, 'labor_per_letter', 0);
  var laborPct = materialsTotal * (num(p, 'labor_percent', 0) / 100);
  var laborTotal = laborFixed + laborPct;

  var multiplier = Math.max(0.1, num(p, 'markup_multiplier', 1));
  var minOrder = Math.max(0, num(p, 'min_order_price', 0));
  var roundStep = Math.max(1, num(p, 'round_step', 1));

  var rawTotal = (materialsTotal + laborTotal) * multiplier;
  var bounded = Math.max(minOrder, rawTotal);
  var totalPriceRub = Math.ceil(bounded / roundStep) * roundStep;

  var result = {
    ok: true,
    totalPriceRub: totalPriceRub,
    currency: 'RUB'
  };

  var expectedPin = String(p['admin_pin'] !== undefined ? p['admin_pin'] : '').trim();
  var reqPin = String(payload.adminPin || '').trim();
  if (reqPin && expectedPin && reqPin === expectedPin) {
    result.adminAuthorized = true;
    result.breakdown = {
      items: items,
      materialsTotal: Math.round(materialsTotal),
      laborFixed: Math.round(laborFixed),
      laborPct: Math.round(laborPct),
      laborTotal: Math.round(laborTotal),
      markupMultiplier: multiplier,
      minOrderPrice: minOrder,
      rawTotal: Math.round(rawTotal),
      totalPriceRub: totalPriceRub
    };
  } else if (reqPin) {
    result.adminAuthorized = false;
  }

  return result;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var body = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(body);
    return jsonResponse(calculateSignPrice(payload));
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (p.ping === '1') {
      return jsonResponse({ ok: true, status: 'ready' });
    }
    return jsonResponse(calculateSignPrice({
      totalLeds: p.totalLeds,
      tapeLengthM: p.tapeLengthM,
      acrylicAreaM2: p.acrylicAreaM2,
      pvcAreaM2: p.pvcAreaM2,
      profileDepthMm: p.profileDepthMm,
      profileLengthM: p.profileLengthM,
      frameEnabled: p.frameEnabled === '1' || p.frameEnabled === 'true',
      frameLengthM: p.frameLengthM,
      lettersCount: p.lettersCount,
      psuList: p.psuList ? String(p.psuList).split(',').map(Number) : [],
      adminPin: p.adminPin || ''
    }));
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}
