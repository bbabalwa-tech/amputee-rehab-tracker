/**
 * Loads backend/Code.gs into Node.js with pretend versions of the Google
 * services it uses (SpreadsheetApp, Sheets, Session, Utilities, ContentService,
 * UrlFetchApp, Logger, ScriptApp, LockService). This lets the tests run on any computer with no Google account.
 *
 * Only the small parts of each Google service that Code.gs calls are faked.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CODE_PATH = path.join(__dirname, "..", "Code.gs");
const SA_TIME_ZONE = "Africa/Johannesburg";

/** Same output as Utilities.formatDate(date, timeZone, "yyyy-MM-dd"). */
function formatDay(date, timeZone) {
  // The en-CA locale writes dates as 2025-07-10.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Same output as Utilities.formatDate(date, timeZone, "Z"): the zone's offset
 * from UTC at that moment, like "+0200".
 */
function formatOffset(date, timeZone) {
  const part = new Intl.DateTimeFormat("en-GB", { timeZone: timeZone, timeZoneName: "longOffset" })
    .formatToParts(date)
    .find((p) => p.type === "timeZoneName").value; // "GMT+02:00", or "GMT" for UTC
  const match = /([+-])(\d{2}):(\d{2})/.exec(part);
  return match ? match[1] + match[2] + match[3] : "+0000";
}

/** Turns "C5" into { row: 5, column: 3 }. */
function parseA1(a1) {
  const match = /^([A-Z]+)(\d+)$/.exec(a1);
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  return { row: Number(match[2]), column: column };
}

let nextSheetId = 100;

/** The refusal Google Sheets gives for a format on a typed Table column. */
const TYPED_COLUMN_ERROR = "You can't set the number format of cells in a typed column.";

/** Formats that make Sheets hand a number cell to Apps Script as a Date. */
function isDateFormat(pattern) {
  return /d/.test(pattern || "") && /y/.test(pattern || "");
}

/** A date serial (days since 30 Dec 1899, South African clock) as a Date. */
function serialToDate(serial) {
  const wallClockMs = (serial - 25569) * 86400000;
  return new Date(Math.round(wallClockMs) - 2 * 3600000);
}

/**
 * A pretend Sheet tab holding a header row plus data rows.
 * sheet.numberFormats records formats set on it, keyed by "row,column".
 * sheet.typedColumns lists the column numbers (1 = A) that belong to a Table
 * column with its own type, like the live Followups Table's scheduled_date.
 *
 * Writes show up in sheet.rows straight away, but, as in Apps Script, they
 * are only final once the spreadsheet is flushed (see loadCode). A format on
 * a typed column is not refused at the call: the refusal comes at the next
 * flush or read, and then every write since the last flush is undone.
 */
function fakeSheet(name, rows, parent) {
  const sheetId = nextSheetId++;
  const sheet = {
    rows: rows,
    frozenRows: 0,
    format: {},
    numberFormats: {},
    typedColumns: [],
    maxRows: 1000,
    getName: () => name,
    getSheetId: () => sheetId,
    getParent: () => parent,
    getMaxRows: () => sheet.maxRows,
    getLastColumn: () => (rows.length ? rows[0].length : 0),
    getLastRow: () => {
      parent.beforeRead();
      return rows.length;
    },
    getRange: (row, col, numRows, numCols) => {
      const range = {
        getValues: () => {
          parent.beforeRead();
          return rows.slice(row - 1, row - 1 + numRows).map((r, i) => {
            const out = r.slice(col - 1, col - 1 + numCols).map((v, j) => {
              const format = sheet.numberFormats[row + i + "," + (col + j)];
              const typed = sheet.typedColumns.indexOf(col + j) !== -1;
              return typeof v === "number" && (typed || isDateFormat(format)) ? serialToDate(v) : v;
            });
            while (out.length < numCols) out.push("");
            return out;
          });
        },
        setValues: (values) => {
          values.forEach((valueRow, i) => {
            const target = rows[row - 1 + i] || (rows[row - 1 + i] = []);
            valueRow.forEach((v, j) => {
              target[col - 1 + j] = v;
            });
          });
          return range;
        },
        setDataValidation: (rule) => {
          for (let c = col; c < col + numCols; c++) {
            if (sheet.rejectValidation) {
              parent.pendingError = new Error(sheet.rejectValidation);
              return range;
            }
            sheet.validation[c] = Object.assign({ fromRow: row, numRows: numRows }, rule);
          }
          return range;
        },
        tabName: name,
        column: col,
        setFontWeight: (weight) => {
          sheet.format.fontWeight = weight;
          return range;
        },
        setBackground: (colour) => {
          sheet.format.background = colour;
          return range;
        },
        setNumberFormat: (pattern) => {
          for (let c = col; c < col + numCols; c++) {
            if (sheet.typedColumns.indexOf(c) !== -1) {
              parent.pendingError = new Error(TYPED_COLUMN_ERROR);
              return range;
            }
          }
          for (let r = row; r < row + numRows; r++) {
            for (let c = col; c < col + numCols; c++) sheet.numberFormats[r + "," + c] = pattern;
          }
          return range;
        },
      };
      return range;
    },
    getRangeList: (a1List) => ({
      setNumberFormat: (pattern) => {
        a1List.forEach((a1) => {
          const cell = parseA1(a1);
          if (sheet.typedColumns.indexOf(cell.column) !== -1) {
            parent.pendingError = new Error(TYPED_COLUMN_ERROR);
            return;
          }
          sheet.numberFormats[cell.row + "," + cell.column] = pattern;
        });
      },
    }),
    setFrozenRows: (n) => {
      sheet.frozenRows = n;
    },
    // sheet.validation records each dropdown set with setDataValidation,
    // keyed by column number: { kind: "list", values } or { kind: "range", range }.
    validation: {},
    columnWidths: {},
    setColumnWidth: (column, width) => {
      sheet.columnWidths[column] = width;
    },
    /** Puts `count` empty columns after column `after` in every row, like Sheets. */
    insertColumnsAfter: (after, count) => {
      rows.forEach((r) => {
        while (r.length < after) r.push("");
        r.splice(after, 0, ...new Array(count).fill(""));
      });
    },
    appendRow: (r) => rows.push(r),
  };
  return sheet;
}

/**
 * Pretend SpreadsheetApp.newDataValidation(). build() gives a plain object
 * saying what the rule allows, which setDataValidation records on the sheet:
 *   { kind: "list", values, showDropdown, allowInvalid }
 *   { kind: "range", tab, column, allowInvalid }
 */
function fakeValidationBuilder() {
  const rule = { allowInvalid: true };
  const builder = {
    requireValueInList: (values, showDropdown) => {
      Object.assign(rule, { kind: "list", values: values.slice(), showDropdown });
      return builder;
    },
    requireValueInRange: (range, showDropdown) => {
      Object.assign(rule, {
        kind: "range",
        tab: range.tabName,
        column: range.column,
        showDropdown,
      });
      return builder;
    },
    setAllowInvalid: (allow) => {
      rule.allowInvalid = allow;
      return builder;
    },
    build: () => Object.assign({}, rule),
  };
  return builder;
}

/** A pretend trigger: { handler, type, schedule }, with Apps Script's getters. */
function fakeTrigger(fields) {
  return Object.assign({ schedule: {} }, fields, {
    getHandlerFunction() {
      return this.handler;
    },
    getEventType() {
      return this.type;
    },
  });
}

/**
 * Pretend ScriptApp, keeping the project's triggers in the given list.
 * newTrigger(...).timeBased().everyDays(1).atHour(6).inTimezone(tz).create()
 * adds { handler, type: "CLOCK", schedule: { everyDays, atHour, timeZone } }.
 */
function fakeScriptApp(triggers) {
  return {
    EventType: { CLOCK: "CLOCK", ON_OPEN: "ON_OPEN" },
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger: (trigger) => {
      const i = triggers.indexOf(trigger);
      if (i !== -1) triggers.splice(i, 1);
    },
    newTrigger: (handler) => {
      const schedule = {};
      const builder = {
        timeBased: () => builder,
        everyDays: (n) => Object.assign(schedule, { everyDays: n }) && builder,
        atHour: (h) => Object.assign(schedule, { atHour: h }) && builder,
        inTimezone: (tz) => Object.assign(schedule, { timeZone: tz }) && builder,
        create: () => {
          const trigger = fakeTrigger({ handler, type: "CLOCK", schedule });
          triggers.push(trigger);
          return trigger;
        },
      };
      return builder;
    },
  };
}

/**
 * Loads Code.gs. Options:
 *   tabs:          { "Patients": [[headers], [row], ...], ... }
 *   now:           the moment "now" should be (a Date)
 *   sheetTimeZone: the spreadsheet's time zone setting
 *   config:        values to put into Code.gs's CONFIG, for example
 *                  { GOOGLE_CLIENT_ID: "test-client" }
 *   tokenInfo:     function(token) returning { code, body } for the pretend
 *                  Google token check. Without it, every token is refused.
 *   tables:        tabs that are Google Sheets Tables, for example
 *                  { Followups: { tableId: "t1", columnNames: [...],
 *                  columnTypes: { scheduled_date: "DATE" } } }
 *   triggers:      the project's triggers before the test, for example
 *                  [{ handler: "scheduleFollowups", type: "CLOCK" }]
 *   lockBusy:      true to pretend another run holds the script lock
 *
 * The returned context also has endExecution(), which does what Apps Script
 * does when a run ends: it flushes the writes still waiting, and throws if
 * Sheets refuses any of them.
 */
function loadCode(options) {
  const opts = options || {};
  const tabs = {};
  const committed = {}; // each tab's rows and formats as of the last flush
  const snapshot = (name) => {
    committed[name] = {
      rows: tabs[name].rows.map((r) => r.slice()),
      numberFormats: Object.assign({}, tabs[name].numberFormats),
    };
  };
  const spreadsheet = {
    pendingError: null,
    getId: () => "test-spreadsheet",
    getSheetByName: (name) => tabs[name] || null,
    getSpreadsheetTimeZone: () => opts.sheetTimeZone || SA_TIME_ZONE,
    insertSheet: (name) => {
      tabs[name] = fakeSheet(name, [], spreadsheet);
      snapshot(name);
      return tabs[name];
    },
    /** SpreadsheetApp.flush(): keep every write, or undo them all and throw. */
    flush: () => {
      const error = spreadsheet.pendingError;
      if (error) {
        spreadsheet.pendingError = null;
        Object.keys(tabs).forEach((name) => {
          const sheet = tabs[name];
          sheet.rows.length = 0;
          committed[name].rows.forEach((r) => sheet.rows.push(r.slice()));
          sheet.numberFormats = Object.assign({}, committed[name].numberFormats);
        });
        throw error;
      }
      Object.keys(tabs).forEach(snapshot);
    },
    /** Apps Script sends waiting writes before it reads, so a refusal surfaces here. */
    beforeRead: () => {
      if (spreadsheet.pendingError) spreadsheet.flush();
    },
  };
  Object.keys(opts.tabs || {}).forEach((name) => {
    tabs[name] = fakeSheet(name, opts.tabs[name], spreadsheet);
  });
  const tables = opts.tables || {};
  Object.keys(tables).forEach((name) => {
    const table = tables[name];
    const types = table.columnTypes || {};
    if (tabs[name]) {
      tabs[name].typedColumns = table.columnNames
        .map((columnName, i) => (types[columnName] ? i + 1 : 0))
        .filter((n) => n > 0);
    }
  });
  Object.keys(tabs).forEach(snapshot);
  const sheetsApiCalls = [];
  const logs = [];
  const tokenInfoCalls = [];
  const tokenInfo = opts.tokenInfo || (() => ({ code: 400, body: '{"error":"invalid_token"}' }));
  const triggers = (opts.triggers || []).map((t) => fakeTrigger(t));
  const lock = { busy: Boolean(opts.lockBusy), held: false };
  const RealDate = Date;
  const fixedNow = opts.now ? opts.now.getTime() : RealDate.now();

  // A Date that says "now" is fixedNow, so tests always run on the same day.
  function FakeDate(...args) {
    if (!(this instanceof FakeDate)) return new RealDate(fixedNow).toString();
    return args.length ? new RealDate(...args) : new RealDate(fixedNow);
  }
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.now = () => fixedNow;
  FakeDate.prototype = RealDate.prototype;

  const context = {
    Date: FakeDate,
    Session: {
      getEffectiveUser: () => ({ getEmail: () => "owner@example.com" }),
      getScriptTimeZone: () => SA_TIME_ZONE,
    },
    Utilities: {
      getUuid: () => "uuid-" + Math.random().toString(16).slice(2),
      formatDate: (date, timeZone, pattern) => {
        if (pattern === "yyyy-MM-dd") return formatDay(date, timeZone);
        if (pattern === "Z") return formatOffset(date, timeZone);
        throw new Error("Fake only supports the patterns yyyy-MM-dd and Z");
      },
    },
    SpreadsheetApp: {
      openById: () => spreadsheet,
      flush: () => spreadsheet.flush(),
      newDataValidation: fakeValidationBuilder,
    },
    UrlFetchApp: {
      fetch: (url) => {
        const token = decodeURIComponent(url.split("?id_token=")[1] || "");
        tokenInfoCalls.push(token);
        const answer = tokenInfo(token);
        return {
          getResponseCode: () => answer.code,
          getContentText: () => answer.body,
        };
      },
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (text) => ({
        text: text,
        mimeType: null,
        setMimeType(m) {
          this.mimeType = m;
          return this;
        },
        getContent() {
          return this.text;
        },
      }),
    },
    Logger: { log: (x) => logs.push(x) },
    ScriptApp: fakeScriptApp(triggers),
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (lock.busy) return false;
          lock.held = true;
          return true;
        },
        releaseLock: () => {
          lock.held = false;
        },
      }),
    },
    Sheets: opts.noSheetsService
      ? undefined
      : fakeSheetsService(tabs, tables, sheetsApiCalls, committed),
  };
  if (opts.noSheetsService) delete context.Sheets;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(CODE_PATH, "utf8"), context, { filename: "Code.gs" });
  // CONFIG is a const inside Code.gs, so it is not on the context object.
  // Changing its properties from inside the same context works.
  if (opts.config) {
    context.__configOverrides = opts.config;
    vm.runInContext("Object.assign(CONFIG, __configOverrides);", context);
  }
  context.logs = logs;
  context.tokenInfoCalls = tokenInfoCalls;
  context.tabs = tabs;
  context.triggers = triggers;
  context.lock = lock;
  context.sheetsApiCalls = sheetsApiCalls;
  context.tables = tables;
  context.endExecution = () => spreadsheet.flush();
  return context;
}

/**
 * A pretend "Sheets" advanced service (the Sheets API). Only the two calls
 * Code.gs makes are faked:
 *   Sheets.Spreadsheets.get       lists the Tables on each tab
 *   Sheets.Spreadsheets.batchUpdate with appendCells, which adds the row to
 *                                 the end of the Table's tab
 * tables is { "Followups": { tableId: "t1", columnNames: [...],
 * columnTypes: { scheduled_date: "DATE" } } }.
 * Like the real API, appendCells is refused (and adds nothing) when its
 * sheetId is not the Table's tab (a missing sheetId counts as 0), or when it
 * would set a number format on a Table that has typed columns. A Sheets API call
 * is saved at once, so the new row is also kept if a later flush fails.
 */
function fakeSheetsService(tabs, tables, calls, committed) {
  return {
    Spreadsheets: {
      get: (spreadsheetId, params) => {
        calls.push({ method: "get", spreadsheetId: spreadsheetId, params: params });
        return {
          sheets: Object.keys(tabs).map((name) => {
            const table = tables[name];
            return {
              properties: { sheetId: tabs[name].getSheetId() },
              tables: table
                ? [
                    {
                      tableId: table.tableId,
                      name: name,
                      columnProperties: table.columnNames.map((columnName, i) => {
                        const column = { columnIndex: i, columnName: columnName };
                        const type = (table.columnTypes || {})[columnName];
                        if (type) column.columnType = type;
                        return column;
                      }),
                    },
                  ]
                : undefined,
            };
          }),
        };
      },
      batchUpdate: (body, spreadsheetId) => {
        calls.push({ method: "batchUpdate", spreadsheetId: spreadsheetId, body: body });
        body.requests.forEach((request) => {
          if (request.addTable) {
            addFakeTable(tabs, tables, request.addTable.table);
            return;
          }
          const append = request.appendCells;
          const tabName = Object.keys(tables).find((n) => tables[n].tableId === append.tableId);
          if (!tabName) throw new Error("No table with id " + append.tableId);
          // The real API checks sheetId even when tableId is given; left out it means 0.
          const sheetId = append.sheetId || 0;
          if (sheetId !== tabs[tabName].getSheetId()) {
            throw new Error("Invalid requests[0].appendCells: No grid with id: " + sheetId);
          }
          const hasTypedColumns = Object.keys(tables[tabName].columnTypes || {}).length > 0;
          if (hasTypedColumns && /userEnteredFormat/.test(append.fields)) {
            throw new Error(TYPED_COLUMN_ERROR);
          }
          append.rows.forEach((row) => {
            const values = row.values.map(cellDataToValue);
            tabs[tabName].rows.push(values);
            committed[tabName].rows.push(values.slice());
          });
        });
        return {};
      },
    },
  };
}

/**
 * Does what the Sheets API's addTable request does to the pretend Sheet: the
 * tab becomes a Table, and its typed columns (DATE, DROPDOWN, ...) refuse
 * number formats from then on, as in Sheets. tables[tabName].added keeps the
 * request's own description for the tests to check.
 */
function addFakeTable(tabs, tables, table) {
  const tabName = Object.keys(tabs).find((n) => tabs[n].getSheetId() === table.range.sheetId);
  if (!tabName) throw new Error("No grid with id: " + table.range.sheetId);
  if (tables[tabName]) throw new Error("This range already holds a table.");
  const columnTypes = {};
  table.columnProperties.forEach((column) => {
    if (column.columnType) columnTypes[column.columnName] = column.columnType;
  });
  tables[tabName] = {
    tableId: "table-" + tabName,
    columnNames: table.columnProperties.map((column) => column.columnName),
    columnTypes,
    added: table,
  };
  tabs[tabName].typedColumns = table.columnProperties
    .filter((column) => column.columnType)
    .map((column) => column.columnIndex + 1);
}

/**
 * Turns a Sheets API CellData object into the value stored in the cell. A
 * date is stored as its serial number; getValues() hands it back as a Date
 * once the cell has a date format or is in a typed Date column.
 */
function cellDataToValue(cell) {
  const v = cell.userEnteredValue;
  if (!v) return "";
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  return v.numberValue;
}

/**
 * A date cell as Google Sheets hands it to Apps Script: midnight on that
 * calendar day in the spreadsheet's time zone. South Africa is always UTC+2
 * (no daylight saving), so midnight there is 22:00 UTC the day before.
 */
function sheetDateCell(isoDay) {
  return new Date(isoDay + "T00:00:00+02:00");
}

module.exports = { loadCode, sheetDateCell, formatDay, SA_TIME_ZONE };
