/* ------------------------------------------------------------------ */
/* 初次設定：在 Apps Script 編輯器手動執行（重複執行也安全）               */
/* ------------------------------------------------------------------ */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());
  fixSpreadsheetTimeZone_(ss);

  var stamp = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd-HHmm');
  var v1 = props.getProperty('MIGRATED_V1') ? null : readV1Data_(ss);

  Object.keys(SHEETS).forEach(function (key) {
    var def = SHEETS[key];
    var sh = ss.getSheetByName(def.name);
    // 舊版（欄位不同）的表先改名保留，不刪資料
    if (sh) {
      var curCells = sh.getRange(1, 1, 1, sh.getLastColumn() || 1).getValues()[0].map(String);
      while (curCells.length && curCells[curCells.length - 1] === '') curCells.pop(); // 去掉尾端的空白標題
      var cur = curCells.join('|');
      // 只是在最後面新增欄位（例如 Events 加上 theme）：直接補上標題，資料不動
      var appendedOnly = def.headers.join('|').indexOf(cur + '|') === 0;
      if (cur !== def.headers.join('|') && sh.getLastRow() > 0 && !appendedOnly) {
        sh.setName(def.name + '_old_' + stamp);
        sh = null;
      }
    }
    if (!sh) sh = ss.insertSheet(def.name);
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  ['工作表1', 'Sheet1', 'Admins'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && s.getLastRow() <= 1 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });
  var oldAdmins = ss.getSheetByName('Admins');
  if (oldAdmins) oldAdmins.setName('Admins_old_' + stamp);

  if (!props.getProperty('SESSION_SECRET')) {
    props.setProperty('SESSION_SECRET', randomHex_(32) + randomHex_(32));
  }

  // 舊版 Users 表裡被存成數字（精度已遺失）的 ID 直接移除，等本人下次登入會重新建立
  var usersSheet = ss.getSheetByName(SHEETS.USERS.name);
  if (usersSheet && usersSheet.getLastRow() > 1) {
    var uvals = usersSheet.getRange(2, 1, usersSheet.getLastRow() - 1, 1).getValues();
    for (var i = uvals.length - 1; i >= 0; i--) if (typeof uvals[i][0] === 'number') usersSheet.deleteRow(i + 2);
  }

  if (v1) {
    migrateV1_(v1);
    props.setProperty('MIGRATED_V1', new Date().toISOString());
  }

  var missing = [];
  if (!props.getProperty('DISCORD_CLIENT_SECRET')) missing.push('指令碼屬性 DISCORD_CLIENT_SECRET');
  Logger.log(missing.length ? '試算表已建立，但還缺：' + missing.join('、') : '設定完成 ✅');
}

/**
 * 試算表時區必須和程式時區（appsscript.json 的 Asia/Taipei）一致，
 * 否則寫進去的時間讀回來會整個偏移（例如美西時區會差 8 小時，導致登入被當成已過期、活動時間錯亂）。
 * 改時區時，試算表裡的「時鐘數字」不會變，所以要把既有的時間用舊時區重新解讀後寫回正確的瞬間。
 */
function fixSpreadsheetTimeZone_(ss) {
  var target = Session.getScriptTimeZone();
  var oldTz = ss.getSpreadsheetTimeZone();
  if (oldTz === target) return;
  var FMT = 'yyyy-MM-dd HH:mm:ss';
  // 先切時區（時區一致後讀出來的時鐘數字才可靠），再把每個時間格的數字當成「舊時區的當地時間」換算回真正的瞬間
  ss.setSpreadsheetTimeZone(target);
  SpreadsheetApp.flush();
  var fixed = 0;
  Object.keys(SHEETS).forEach(function (key) {
    var sh = ss.getSheetByName(SHEETS[key].name);
    if (!sh || sh.getLastRow() < 2 || sh.getLastColumn() < 1) return;
    var range = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn());
    var values = range.getValues();
    var changed = false;
    var out = values.map(function (r) {
      return r.map(function (v) {
        if (v instanceof Date) {
          changed = true; fixed++;
          return Utilities.parseDate(Utilities.formatDate(v, target, FMT), oldTz, FMT);
        }
        return typeof v === 'string' ? toCell_(v) : v; // 原本的字串保持純文字
      });
    });
    if (changed) range.setValues(out);
  });
  SpreadsheetApp.flush();
  Logger.log('試算表時區已由 ' + oldTz + ' 改為 ' + target + '，並修正 ' + fixed + ' 個時間欄位');
}
