import assert from "node:assert/strict";

const { checkGrant } = await import("./index.js");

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

console.log("checkGrant: all checks passed");
