// Local clipboard text only. 2–32 columns, 1–500 data rows, at most 1 MiB
// in UTF-8 (including the input BOM, if present). Cells remain strings.
// LF is the canonical record separator. Keep line endings inside quoted cells.
(function (root, build) {
  'use strict';
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TabText = api;
})(globalThis, () => {
  'use strict';
  const MAX = 1024 * 1024, COLS = 32, ROWS = 500;
  const sizeError = '表格不能超过 1 MiB（按 UTF-8 计算）。';
  function need(ok, message) {
    if (!ok) throw new TypeError(message);
  }
  function bytes(text, budget) {
    need(typeof text === 'string', '表格和单元格都必须是纯文本。');
    need(text.length <= budget, sizeError);
    let total = 0;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      need(cp < 0xd800 || cp > 0xdfff, '文本含有不完整的 Unicode 字符。');
      total += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      need(total <= budget, sizeError);
    }
    return total;
  }
  // Inspect also after an embedded tab/newline. A plain-text paste target
  // may treat it as a separator even when the enclosing field is quoted.
  function checkCell(cell) {
    need(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(cell),
      '单元格中含有不支持的控制字符。');
    const normalized = cell.normalize('NFKC');
    if (!/[=+@-]/u.test(normalized)) return;
    for (const part of normalized.split(/[\t\r\n]/u)) {
      const value = part.replace(/^[\s\p{Default_Ignorable_Code_Point}]+/u, '');
      if (!/^[=+@-]/u.test(value)) continue;
      // Permit a negative decimal or scientific literal, never an expression.
      need(/^-(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/u.test(value),
        '只接受静态文本和数值，请移除公式或以 =、+、-、@ 开头的指令。');
    }
  }
  function own(obj, key) {
    const entry = obj && Object.getOwnPropertyDescriptor(obj, key);
    need(entry && Object.hasOwn(entry, 'value'), '表格需要完整的表头、行和单元格。');
    return entry.value;
  }
  // Use exactly the same checks on imports and exports, including after edits.
  function validate(table) {
    const headers = own(table, 'headers'), rows = own(table, 'rows');
    need(Array.isArray(headers) && headers.length >= 2 && headers.length <= COLS,
      '请使用 2 至 32 列。');
    need(Array.isArray(rows) && rows.length >= 1 && rows.length <= ROWS,
      '请提供表头和 1 至 500 行数据。');
    const names = new Set(), lines = [];
    let budget = MAX, hasData = false;
    for (let r = -1; r < rows.length; r++) {
      const row = r === -1 ? headers : own(rows, r);
      need(Array.isArray(row) && row.length === headers.length, '数据行与表头的列数不一致。');
      const fields = [];
      for (let c = 0; c < headers.length; c++) {
        const value = own(row, c);
        if (r !== -1 || c !== 0) budget--; // A tab or row separator.
        budget -= bytes(value, budget);
        checkCell(value);
        if (r === -1) {
          const key = value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim();
          need(key && !names.has(key), '表头不能为空或重复。');
          names.add(key);
        } else if (value.trim()) hasData = true;
        if (/["\t\r\n]/u.test(value)) {
          const quoted = '"' + value.replace(/"/gu, '""') + '"';
          budget -= quoted.length - value.length;
          need(budget >= 0, sizeError);
          fields.push(quoted);
        } else fields.push(value);
      }
      lines.push(fields.join('\t'));
    }
    need(hasData, '表格里至少要有一个非空数据项。');
    return lines;
  }
  function serialize(table) {
    return validate(table).join('\n');
  }
  function parse(text) {
    bytes(text, MAX);
    let i = text.startsWith('\ufeff') ? 1 : 0;
    const records = [];
    while (i < text.length) {
      need(records.length <= ROWS, '数据不能超过 500 行。');
      const row = [];
      for (;;) {
        need(row.length < COLS, '表格不能超过 32 列。');
        if (text[i] === '"') {
          const start = ++i;
          for (;;) {
            i = text.indexOf('"', i);
            need(i !== -1, '单元格的引号没有闭合。');
            if (text[i + 1] !== '"') break;
            i += 2;
          }
          row.push(text.slice(start, i++).replace(/""/gu, '"'));
          need(i === text.length || /[\t\r\n]/u.test(text[i]), '闭引号后只能跟分隔符。');
        } else {
          const start = i;
          while (i < text.length && !/[\t\r\n]/u.test(text[i])) {
            need(text[i] !== '"', '单元格中的双引号需要成对转义。');
            i++;
          }
          row.push(text.slice(start, i));
        }
        if (text[i] !== '\t') break;
        i++;
      }
      records.push(row);
      if (text[i] === '\r') i++;
      if (text[i] === '\n') i++;
    }
    const table = {headers:records.shift(), rows:records};
    validate(table);
    return table;
  }
  return Object.freeze({parse, serialize});
});
