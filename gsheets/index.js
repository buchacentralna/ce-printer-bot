import path from "node:path";

import * as Sentry from "@sentry/node";
import { google } from "googleapis";

import { fileExistsAsync } from "../utils/fs.js";

if (process.env.NODE_ENV === "development") {
  await import("dotenv/config");
}

const GOOGLE_SPREADSHEET_ID = process.env.GOOGLE_SPREADSHEET_ID;
const SERVICE_ACCOUNT_PATH = path.resolve(
  process.cwd(),
  "service-account.json",
);

let auth;
if (await fileExistsAsync(SERVICE_ACCOUNT_PATH)) {
  auth = new google.auth.GoogleAuth({
    keyFile: SERVICE_ACCOUNT_PATH,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
} else if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
} else {
  console.warn(
    "Warning: Google Service Account credentials not found. Using local auth if available.",
  );
  auth = new google.auth.GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
}

const sheets = google.sheets({ version: "v4", auth });

let logSheetId = null;

async function getLogSheetId() {
  if (logSheetId !== null) return logSheetId;
  const res = await sheets.spreadsheets.get({ spreadsheetId: GOOGLE_SPREADSHEET_ID });
  const sheet = res.data.sheets.find(s => s.properties.title === "Логи");
  logSheetId = sheet.properties.sheetId;

  return logSheetId;
}

const USERS_SHEET = "Користувачі";
const AUTHORIZED_ROLE = "Авторизований";
const PERMANENT_ROLES = ["Адмін", AUTHORIZED_ROLE];
const TEMP_ROLE = "Тимчасовий";
const NO_ACCESS_ROLE = "Гість";

const sameId = (row, id) => row[1]?.toString() === id.toString();

// shortcut: 30 s cache of the users sheet, so a role edited by hand takes up to 30 s to apply
// Кешуємо проміс, а не результат: альбом із 20 фото дає один запит до Sheets, а не 20
let usersCache = { promise: null, at: 0 };

function getUserRows(fresh = false) {
  if (fresh || !usersCache.promise || Date.now() - usersCache.at > 30_000) {
    const promise = sheets.spreadsheets.values
      .get({
        spreadsheetId: GOOGLE_SPREADSHEET_ID,
        range: `${USERS_SHEET}!A:G`, // Імʼя, Tg ID, Роль, Page counter, Доступ до, Забрано, Посилання
      })
      .then((response) => response.data.values ?? []);
    usersCache = { promise, at: Date.now() };
    promise.catch(() => { if (usersCache.promise === promise) usersCache.promise = null; });
  }
  return usersCache.promise;
}

function hasAccess([, , role, , until]) {
  return (
    PERMANENT_ROLES.includes(role) ||
    (role === TEMP_ROLE && Date.parse(until) > Date.now())
  );
}

/**
 * Перевіряє, чи має користувач доступ: роль "Адмін"/"Авторизований",
 * або "Тимчасовий", поки не минув час у колонці "Доступ до".
 * @param {string|number} telegramId ID користувача
 * @returns {Promise<boolean>}
 */
export async function isUserAuthorized(telegramId) {
  try {
    const rows = await getUserRows();
    return rows.some((row) => sameId(row, telegramId) && hasAccess(row));
  } catch (error) {
    console.error("Error checking authorization:", error);
    Sentry.captureException(error);
    return false;
  }
}

/**
 * Отримує список ID адміністраторів з аркуша "Користувачі".
 * @returns {Promise<string[]>}
 */
export async function getAdminsList() {
  try {
    const rows = await getUserRows();
    return rows
      .filter(([, id, role]) => role?.toString() === "Адмін" && id)
      .map(([, id]) => id.toString());
  } catch (error) {
    console.error("Error getting admin list:", error);
    Sentry.captureException(error);
    return [];
  }
}

// Колонки E "Доступ до", F "Забрано" і G "Посилання" з'являються при першій видачі тимчасового доступу
async function getUsersSheet() {
  const res = await sheets.spreadsheets.get({
    spreadsheetId: GOOGLE_SPREADSHEET_ID,
    fields: "sheets.properties",
  });
  const { sheetId, gridProperties } = res.data.sheets.find(
    (s) => s.properties.title === USERS_SHEET,
  ).properties;
  if (gridProperties.columnCount < 7) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      requestBody: {
        requests: [{ appendDimension: { sheetId, dimension: "COLUMNS", length: 7 - gridProperties.columnCount } }],
      },
    });
    await sheets.spreadsheets.values.update({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      range: `${USERS_SHEET}!E1:G1`,
      valueInputOption: "RAW",
      requestBody: { values: [["Доступ до", "Забрано", "Посилання"]] },
    });
  }
  return sheetId;
}

/**
 * Чи можна видати доступ, без запису в таблицю.
 * @param {string[][]} own Рядки цього користувача
 * @param {string} until Час завершення нового доступу (ISO)
 * @param {number} [inviteIssuedAt] Час створення посилання (ms); без нього — видає адмін
 * @returns {"permanent"|"unchanged"|"revoked"|null} null — можна видавати
 */
export function checkGrant(own, until, inviteIssuedAt) {
  if (own.some((row) => PERMANENT_ROLES.includes(row[2]))) return "permanent";
  if (inviteIssuedAt === undefined) return null; // кнопка адміна завжди перезаписує
  // Повторне відкриття посилання не скорочує довший доступ і не будить адмінів
  if (own.some((row) => row[2] === TEMP_ROLE && Date.parse(row[4]) >= Date.parse(until))) {
    return "unchanged";
  }
  // Посилання, створене до останнього «Забрати доступ» (колонка F), доступ не повертає
  if (own.some((row) => inviteIssuedAt <= Date.parse(row[5]))) return "revoked";
  return null;
}

const inviteIds = (row) => row[6]?.split(" ") ?? [];

/**
 * Чи всі місця за посиланням зайняті іншими людьми. Місце тримається і після «Забрати доступ».
 * @param {string[][]} rows Усі рядки аркуша
 * @param {{id: string, limit: number}} invite limit 0 — без ліміту
 */
export function isInviteFull(rows, telegramId, { id, limit }) {
  const guests = new Set(rows.filter((row) => inviteIds(row).includes(id)).map((row) => row[1].toString()));
  return limit > 0 && !guests.has(telegramId.toString()) && guests.size >= limit;
}

// shortcut: черга в межах одного процесу; якщо машин на Fly стане кілька, ліміт може перевищитись на одночасних входах
let grantQueue = Promise.resolve();

/**
 * Дає тимчасовий доступ (по одному, щоб двоє не зайняли останнє місце одночасно): існуючому рядку ставить роль "Тимчасовий" і час,
 * новому користувачу додає рядок. Постійну роль не чіпає.
 * Помилки не ковтає — адмін має побачити, що доступ не видано.
 * @param {string|number} telegramId
 * @param {string} name Імʼя для колонки A
 * @param {string} until Час завершення (ISO з offset, напр. 2026-12-12T18:00+02:00)
 * @param {{id: string, issuedAt: number, limit: number}} [invite] Посилання, за яким прийшла людина;
 *   без нього доступ видає адмін
 * @returns {Promise<"granted"|"permanent"|"unchanged"|"revoked"|"full">}
 */
export function grantTemporaryAccess(telegramId, name, until, invite) {
  const result = grantQueue.then(() => grant(telegramId, name, until, invite));
  grantQueue = result.catch(() => {});
  return result;
}

/**
 * Дає доступ назавжди: роль "Авторизований". Забирається лише вручну в таблиці.
 * @returns {Promise<"granted"|"permanent">}
 */
export function grantPermanentAccess(telegramId, name) {
  return grantTemporaryAccess(telegramId, name, "");
}

// Порожній until — доступ назавжди
async function grant(telegramId, name, until, invite) {
  const role = until ? TEMP_ROLE : AUTHORIZED_ROLE;
  const rows = await getUserRows(true);
  const refused = checkGrant(
    rows.filter((row) => sameId(row, telegramId)),
    until,
    invite?.issuedAt,
  );
  if (refused) return refused;
  if (invite && isInviteFull(rows, telegramId, invite)) return "full";
  const sheetId = await getUsersSheet();
  const index = rows.findIndex((row) => sameId(row, telegramId));

  if (index >= 0) {
    const rowNumber = index + 1;
    // Попередні посилання лишаються, інакше їхні місця звільнились би
    const invites = new Set([...inviteIds(rows[index]), invite?.id].filter(Boolean));
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      requestBody: {
        valueInputOption: "RAW",
        data: [
          { range: `${USERS_SHEET}!C${rowNumber}`, values: [[role]] },
          { range: `${USERS_SHEET}!E${rowNumber}`, values: [[until]] },
          { range: `${USERS_SHEET}!G${rowNumber}`, values: [[[...invites].join(" ")]] },
        ],
      },
    });
  } else {
    // RAW: імʼя приходить від користувача Telegram, не даємо йому стати формулою
    const res = await sheets.spreadsheets.values.append({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      range: `${USERS_SHEET}!A:G`,
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [[name, Number(telegramId), role, "", until, "", invite?.id ?? ""]] },
    });
    const rowNumber = Number(res.data.updates.updatedRange.match(/(\d+):/)[1]);
    // Формула "Page counter" копіюється з D2, щоб посилання на B підлаштувались під новий рядок
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      requestBody: {
        requests: [{
          copyPaste: {
            source: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 3, endColumnIndex: 4 },
            destination: { sheetId, startRowIndex: rowNumber - 1, endRowIndex: rowNumber, startColumnIndex: 3, endColumnIndex: 4 },
            pasteType: "PASTE_FORMULA",
          },
        }],
      },
    });
  }
  usersCache.promise = null;
  return "granted";
}

/**
 * Забирає тимчасовий доступ (роль знову "Гість", час у колонці F). Постійні ролі не чіпає.
 * Видача доступу F не чіпає, тож посилання, створені до цього часу, не спрацюють і пізніше.
 * @param {string} revokedAt Час (ISO з offset і секундами)
 * @returns {Promise<"revoked"|"expired"|"none">} expired — доступ уже закінчився сам
 */
export async function revokeTemporaryAccess(telegramId, revokedAt) {
  const rows = await getUserRows(true);
  const temp = rows.map((row, i) => [row, i + 1]).filter(([row]) => sameId(row, telegramId) && row[2] === TEMP_ROLE);
  if (temp.length === 0) return "none";
  const data = temp.map(([, n]) => ({
    range: `${USERS_SHEET}!C${n}:F${n}`,
    values: [[NO_ACCESS_ROLE, null, "", revokedAt]], // null — не чіпати формулу в D
  }));
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: GOOGLE_SPREADSHEET_ID,
    requestBody: { valueInputOption: "RAW", data },
  });
  usersCache.promise = null;
  return temp.some(([row]) => hasAccess(row)) ? "revoked" : "expired";
}

/**
 * Записує лог про друк в аркуш "Логи".
 * @param {Object} data Дані про друк (chatId, fileName, pages, copies, printType, isColor)
 */
export async function logPrintAction(data) {
  const { chatId, fileName, pages, copies, printType, isColor } = data;
  const date = new Date().toISOString().split("T")[0];

  try {
    const sheetId = await getLogSheetId();

    // Insert a blank row after the header (index 1 = row 2)
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      requestBody: {
        requests: [{
          insertDimension: {
            range: { sheetId, dimension: "ROWS", startIndex: 1, endIndex: 2 },
            inheritFromBefore: false,
          },
        }],
      },
    });

    // Write the log data into the newly inserted row
    await sheets.spreadsheets.values.update({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      range: "Логи!A2:G2",
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [[date, chatId.toString(), fileName, pages, copies, printType, isColor]],
      },
    });
  } catch (error) {
    console.error("Error logging print action:", error);
    Sentry.captureException(error);
  }
}

/**
 * Повертає статистику користувача за поточний місяць.
 * @param {string|number} chatId ID чату користувача
 * @returns {Promise<number>} Сумарна кількість сторінок
 */
export async function getUserStats(chatId) {
  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      range: "Логи!A:D", // Дата, ID, Назва, Сторінки
    });

    const rows = response.data.values;
    if (!rows || rows.length <= 1) return 0; // Пусто або тільки заголовок

    const currentMonth = new Date().toISOString().slice(0, 7); // YYYY-MM

    const totalPages = rows
      .slice(1) // Пропускаємо заголовок
      .filter((row) => {
        const rowDate = row[0]; // Припускаємо формат YYYY-MM-DD
        const rowChatId = row[1];
        return (
          rowChatId?.toString() === chatId.toString() &&
          rowDate?.startsWith(currentMonth)
        );
      })
      .reduce((sum, row) => sum + (parseInt(row[3]) || 0), 0);

    return totalPages;
  } catch (error) {
    console.error("Error getting user stats:", error);
    Sentry.captureException(error);
    return 0;
  }
}

/**
 * Генерує CSV звіт за останні 3 місяці.
 * @returns {Promise<string>} CSV дані
 */
export async function generateQuarterlyReport() {
  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: GOOGLE_SPREADSHEET_ID,
      range: "Логи!A:F",
    });

    const rows = response.data.values;
    if (!rows || rows.length === 0)
      return "Дата,ID,Файл,Сторінки,Копії,Тип,Колір\n";

    const now = new Date();
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(now.getMonth() - 3); // TODO refactor (use actual quarter instead of last 3 monthes)

    const filteredRows = rows.slice(1).filter((row) => {
      const rowDate = new Date(row[0]);
      return rowDate >= threeMonthsAgo;
    });

    const csvContent = [
      rows[0].join(","), // Заголовок
      ...filteredRows.map((row) => row.join(",")),
    ].join("\n");

    return csvContent;
  } catch (error) {
    console.error("Error generating quarterly report:", error);
    Sentry.captureException(error);
    return "Error generating report";
  }
}
