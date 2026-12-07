/* ------------------------------------------------------------------ */
/* 輸入驗證                                                             */
/* ------------------------------------------------------------------ */

/** 移除控制字元、零寬字元與雙向文字控制字元（避免名稱偽裝） */
function cleanText_(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜​-‏‪-‮⁠-⁩﻿]/g, '')
    .trim();
}

function str_(v, max, label, optional) {
  var s = cleanText_(v);
  if (!s && !optional) throw apiError_('BAD_REQUEST', '請填寫' + label);
  if (s.length > max) throw apiError_('BAD_REQUEST', label + '太長了（最多 ' + max + ' 字）');
  return s;
}

function int_(v, min, max, label) {
  var n = Number(v);
  if (typeof v === 'boolean' || v === '' || v == null || !isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
    throw apiError_('BAD_REQUEST', label + '必須是 ' + min + '～' + max + ' 的整數');
  }
  return n;
}

function url_(v, label) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (s.length > LIMITS.url || !/^https:\/\/[^\s"'<>\\]+$/i.test(s)) throw apiError_('BAD_REQUEST', label + '必須是 https 開頭的網址');
  return s;
}

function date_(v, label) {
  var d = new Date(String(v || ''));
  if (isNaN(d.getTime())) throw apiError_('BAD_REQUEST', '請填寫正確的' + label);
  return d;
}

function clip_(s, max) {
  return String(s == null ? '' : s).slice(0, max);
}
