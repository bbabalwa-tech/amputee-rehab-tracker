/**
 * Loads backend/Code.gs into Node.js with pretend versions of the Google
 * services it uses (SpreadsheetApp, Sheets, Session, Utilities, ContentService,
 * UrlFetchApp, Logger). This lets the tests run on any computer with no Google account.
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

/**
 * A pretend Sheet tab holding a header row plus data rows.
 * sheet.numberFormats records formats set on it, keyed by "row,column".
 */
function fakeSheet(name, rows, parent) {
  const sheetId = nextSheetId++;
  const sheet = {
    rows: rows,
    frozenRows: 0,
    format: {},
    numberFormats: {},
    maxRows: 1000,
    getName: () => name,
    getSheetId: () => sheetId,
    getParent: () => parent,
    getMaxRows: () => sheet.maxRows,
    getLastColumn: () => (rows.length ? rows[0].length : 0),
    getLastRow: () => rows.length,
    getRange: (row, col, numRows, numCols) => {
      const range = {
        getValues: () =>
          rows.slice(row - 1, row - 1 + numRows).map((r) => {
            const out = r.slice(col - 1, col - 1 + numCols);
            while (out.length < numCols) out.push("");
            return out;
          }),
        setValues: (values) => {
          values.forEach((valueRow, i) => {
            const target = rows[row - 1 + i] || (rows[row - 1 + i] = []);
            valueRow.forEach((v, j) => {
              target[col - 1 + j] = v;
            });
          });
          return range;
        },
        setFontWeight: (weight) => {
          sheet.format.fontWeight = weight;
          return range;
        },
        setBackground: (colour) => {
          sheet.format.background = colour;
          return range;
        },
        setNumberFormat: (pattern) => {
          if (sheet.refuseNumberFormat) throw new Error("This range is in a typed Table column.");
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
          sheet.numberFormats[cell.row + "," + cell.column] = pattern;
        });
      },
    }),
    setFrozenRows: (n) => {
      sheet.frozenRows = n;
    },
    appendRow: (r) => rows.push(r),
  };
  return sheet;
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
 */
function loadCode(options) {
  const opts = options || {};
  const tabs = {};
  const spreadsheet = {
    getId: () => "test-spreadsheet",
    getSheetByName: (name) => tabs[name] || null,
    getSpreadsheetTimeZone: () => opts.sheetTimeZone || SA_TIME_ZONE,
    insertSheet: (name) => {
      tabs[name] = fakeSheet(name, [], spreadsheet);
      return tabs[name];
    },
  };
  Object.keys(opts.tabs || {}).forEach((name) => {
    tabs[name] = fakeSheet(name, opts.tabs[name], spreadsheet);
  });
  const sheetsApiCalls = [];
  const logs = [];
  const tokenInfoCalls = [];
  const tokenInfo = opts.tokenInfo || (() => ({ code: 400, body: '{"error":"invalid_token"}' }));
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
    SpreadsheetApp: { openById: () => spreadsheet },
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
    Sheets: opts.noSheetsService
      ? undefined
      : fakeSheetsService(tabs, opts.tables || {}, sheetsApiCalls),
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
  context.sheetsApiCalls = sheetsApiCalls;
  return context;
}

/**
 * A pretend "Sheets" advanced service (the Sheets API). Only the two calls
 * Code.gs makes are faked:
 *   Sheets.Spreadsheets.get       lists the Tables on each tab
 *   Sheets.Spreadsheets.batchUpdate with appendCells, which adds the row to
 *                                 the end of the Table's tab
 * tables is { "Followups": { tableId: "t1", columnNames: [...] } }.
 * Cells come back the way Apps Script would read them: a date serial with a
 * date format becomes a Date at midnight (or the clock time) in South Africa.
 */
function fakeSheetsService(tabs, tables, calls) {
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
                      columnProperties: table.columnNames.map((columnName, i) => ({
                        columnIndex: i,
                        columnName: columnName,
                      })),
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
          const append = request.appendCells;
          const tabName = Object.keys(tables).find((n) => tables[n].tableId === append.tableId);
          if (!tabName) throw new Error("No table with id " + append.tableId);
          append.rows.forEach((row) => {
            tabs[tabName].rows.push(row.values.map(cellDataToValue));
          });
        });
        return {};
      },
    },
  };
}

/** Turns a Sheets API CellData object back into what getValues() would give. */
function cellDataToValue(cell) {
  const v = cell.userEnteredValue;
  if (!v) return "";
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  const format = cell.userEnteredFormat && cell.userEnteredFormat.numberFormat;
  if (format && (format.type === "DATE" || format.type === "DATE_TIME")) {
    // Serial days since 30 Dec 1899, as South African wall-clock time.
    const wallClockMs = (v.numberValue - 25569) * 86400000;
    return new Date(Math.round(wallClockMs) - 2 * 3600000);
  }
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
