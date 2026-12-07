/* ------------------------------------------------------------------ */
/* 試算表存取（每次請求內快取讀取結果）                                    */
/* ------------------------------------------------------------------ */

var READ_CACHE_ = {};
var SS_ = null;

function invalidateCache_() {
  READ_CACHE_ = {};
}

function getSpreadsheet_() {
  if (SS_) return SS_;
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  SS_ = SpreadsheetApp.openById(id);
  return SS_;
}

function getSheet_(def) {
  var sh = getSpreadsheet_().getSheetByName(def.name);
  if (!sh) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  return sh;
}

/**
 * 讀取整張表，回傳物件陣列，每筆附上 _row（實際列號）。
 * 字串欄位一律轉成字串（ID 不會被當成數字），布林與日期保持原型別。
 */
function readRows_(def) {
  if (READ_CACHE_[def.name]) return READ_CACHE_[def.name];
  var sh = getSheet_(def);
  var last = sh.getLastRow();
  var out = [];
  if (last >= 2) {
    var values = sh.getRange(2, 1, last - 1, def.headers.length).getValues();
    values.forEach(function (r, i) {
      if (r.join('') === '') return;
      var obj = { _row: i + 2 };
      def.headers.forEach(function (h, j) {
        var v = r[j];
        obj[h] = (v instanceof Date || typeof v === 'boolean' || typeof v === 'number') ? v : String(v);
      });
      // ID 類欄位一律字串
      ['id', 'eventId', 'discordId', 'prizeId', 'actorId'].forEach(function (k) { if (k in obj) obj[k] = String(obj[k]); });
      out.push(obj);
    });
  }
  READ_CACHE_[def.name] = out;
  return out;
}

function findRow_(def, predicate) {
  var rows = readRows_(def);
  for (var i = 0; i < rows.length; i++) if (predicate(rows[i])) return rows[i];
  return null;
}

/**
 * 寫入前處理：字串一律加上 ' 前綴，讓試算表當成純文字。
 * 防止公式注入（例如暱稱取成 =IMPORTXML(...)），也避免長數字 ID 被轉成數字而失去精度。
 */
function toCell_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v === 'boolean' || typeof v === 'number') return v;
  var s = String(v);
  return s === '' ? '' : "'" + s;
}

function appendRow_(def, values) {
  getSheet_(def).appendRow(values.map(toCell_));
  delete READ_CACHE_[def.name];
}

function appendObject_(def, obj) {
  appendRow_(def, def.headers.map(function (h) { return obj[h]; }));
}

function writeRow_(def, row, values) {
  getSheet_(def).getRange(row, 1, 1, values.length).setValues([values.map(toCell_)]);
  delete READ_CACHE_[def.name];
}

function setCell_(def, row, header, value) {
  var col = def.headers.indexOf(header) + 1;
  if (col < 1) throw new Error('Unknown column ' + header);
  getSheet_(def).getRange(row, col).setValue(toCell_(value));
  delete READ_CACHE_[def.name];
}

/** 多欄更新：讀出整列、合併後一次寫回，避免只寫到一半 */
function setCells_(def, row, obj) {
  var sh = getSheet_(def);
  var current = sh.getRange(row, 1, 1, def.headers.length).getValues()[0];
  var values = def.headers.map(function (h, i) {
    if (h in obj) return toCell_(obj[h]);
    var v = current[i];
    return (typeof v === 'string') ? toCell_(v) : v; // 原本的字串也要保持純文字
  });
  sh.getRange(row, 1, 1, values.length).setValues([values]);
  delete READ_CACHE_[def.name];
}
