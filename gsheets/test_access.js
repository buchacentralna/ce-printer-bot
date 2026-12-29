import assert from "node:assert/strict";

import { google } from "googleapis";

// Аркуш у пам'яті замість Google: перевіряємо і рішення, і те, що реально записується
let sheet = [];
let columnCount = 4;
const tick = () => new Promise((r) => setTimeout(r, 5));
const write = (range, values) => {
  const [, col, row] = /!([A-Z])(\d+)/.exec(range);
  values[0].forEach((v, i) => {
    if (v !== null) (sheet[row - 1] ??= [])[col.charCodeAt(0) - 65 + i] = v;
  });
};
google.sheets = () => ({
  spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: { sheetId: 1, title: "Користувачі", gridProperties: { columnCount } } }] } }),
    batchUpdate: async ({ requestBody }) => {
      columnCount += requestBody.requests[0].appendDimension?.length ?? 0;
    },
    values: {
      get: async () => (await tick(), { data: { values: structuredClone(sheet) } }),
      update: async ({ range, requestBody }) => write(range, requestBody.values),
      batchUpdate: async ({ requestBody }) => requestBody.data.forEach((d) => write(d.range, d.values)),
      append: async ({ requestBody }) => {
        await tick();
        sheet.push(requestBody.values[0]);
        return { data: { updates: { updatedRange: `Користувачі!A${sheet.length}:G${sheet.length}` } } };
      },
    },
  },
});

const { checkGrant, grantPermanentAccess, grantTemporaryAccess, isUserAuthorized, revokeTemporaryAccess } = await import("./index.js");

// Рядок: [Імʼя, Tg ID, Роль, Page counter, Доступ до, Забрано]
const t = (iso) => Date.parse(iso);
const until = "2026-12-12T18:00:00+02:00";
const revokedAt11 = "2026-12-12T11:00:00+02:00";

assert.equal(checkGrant([["A", "1", "Адмін"]], until), "permanent");
assert.equal(checkGrant([["A", "1", "Авторизований"]], until, t("2026-12-12T12:00+02:00")), "permanent");
assert.equal(checkGrant([], until, t("2026-12-12T12:00+02:00")), null, "новий гість за посиланням");

// Повторне посилання не скорочує довший доступ; кнопка адміна — скорочує
const has24 = [["A", "1", "Тимчасовий", 0, "2026-12-13T10:00:00+02:00"]];
assert.equal(checkGrant(has24, until, t("2026-12-12T12:00+02:00")), "unchanged");
assert.equal(checkGrant(has24, until), null);

// Посилання, створене до «Забрати доступ», не працює; створене пізніше — працює
const revoked = [["A", "1", "Гість", 0, "", revokedAt11]];
assert.equal(checkGrant(revoked, until, t("2026-12-12T10:00:00+02:00")), "revoked");
assert.equal(checkGrant(revoked, until, t("2026-12-12T11:00:00+02:00")), "revoked", "та сама секунда — ні");
assert.equal(checkGrant(revoked, until, t("2026-12-12T11:00:01+02:00")), null);
assert.equal(checkGrant(revoked, until), null, "адмін кнопкою повертає доступ");

// Після забирання адмін знову дав доступ — старе посилання все одно не працює
const regranted = [["A", "1", "Тимчасовий", 0, "2026-12-12T15:00:00+02:00", revokedAt11]];
assert.equal(checkGrant(regranted, "2026-12-13T10:00:00+02:00", t("2026-12-12T10:00:00+02:00")), "revoked");

// --- Ліміт людей на посилання, із записом в аркуш ---
sheet = [["Імʼя", "Tg ID", "Роль", "Page counter"], ["Старий гість", "5", "Гість", 7]];
const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
const invite = { id: "aaa_6_2", issuedAt: Date.now() - 60_000, limit: 2 };
const enter = (id, link = invite, h = 6) => grantTemporaryAccess(id, `G${id}`, inHours(h), link);

assert.deepEqual(await Promise.all([enter(5), enter(6), enter(7)]), ["granted", "granted", "full"], "одночасно — не більше ліміту");
assert.equal(columnCount, 7);
assert.deepEqual(sheet[0].slice(4), ["Доступ до", "Забрано", "Посилання"]);
assert.equal(sheet[1][3], 7, "лічильник сторінок не зачеплено");
assert.equal(await isUserAuthorized(6), true);
assert.equal(await isUserAuthorized(7), false);
assert.equal(await enter(5, invite, 5), "unchanged", "повторне відкриття");

// Друге посилання не звільняє місце за першим
assert.equal(await enter(5, { ...invite, id: "bbb_12", limit: 0 }, 12), "granted");
assert.equal(sheet[1][6], "aaa_6_2 bbb_12");
assert.equal(await enter(7), "full");

// «Забрати доступ» місце не звільняє, а адмін кнопкою дає доступ поза лімітом
assert.equal(await revokeTemporaryAccess(6, inHours(0)), "revoked");
assert.equal(await isUserAuthorized(6), false);
assert.equal(await enter(6), "revoked");
assert.equal(await enter(7), "full");
assert.equal(await grantTemporaryAccess(7, "G7", inHours(3)), "granted");
assert.equal(await isUserAuthorized(7), true);

// Без ліміту заходять усі
const open = { id: "ccc_6", issuedAt: Date.now(), limit: 0 };
for (const id of [11, 12, 13]) assert.equal(await enter(id, open), "granted");

// --- Назавжди: тимчасовий гість і зовсім нова людина ---
assert.equal(await grantPermanentAccess(5, "G5"), "granted");
assert.deepEqual(sheet[1].slice(2, 5), ["Авторизований", 7, ""]);
assert.equal(sheet[1][6], "aaa_6_2 bbb_12", "місця за посиланнями лишаються зайняті");
assert.equal(await grantPermanentAccess(5, "G5"), "permanent");
assert.equal(await revokeTemporaryAccess(5, inHours(0)), "none", "стара кнопка «Забрати» постійний доступ не чіпає");
assert.equal(await grantPermanentAccess(20, "G20"), "granted");
assert.equal(await isUserAuthorized(20), true);

console.log("access: all checks passed");
