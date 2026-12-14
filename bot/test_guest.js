import assert from "node:assert/strict";

process.env.TELEGRAM_BOT_TOKEN = "test-token";
const { makeInvitePayload, parseInvitePayload, kyivIso, kyivTime, describeUser } = await import("./guest.js");

const until = Date.parse("2026-12-12T16:00:00Z");
const payload = makeInvitePayload(until);
assert.match(payload, /^[\w-]{1,64}$/, "Telegram deep-link payload alphabet/length");
assert.equal(parseInvitePayload(payload), until);

// Підробка часу або підпису не проходить
const forgedExp = payload.replace(/^g[0-9a-z]+/, "g" + Math.floor((until + 86_400_000) / 1000).toString(36));
assert.equal(parseInvitePayload(forgedExp), null);
assert.equal(parseInvitePayload(payload.slice(0, -1) + (payload.endsWith("A") ? "B" : "A")), null);
assert.equal(parseInvitePayload(undefined), null);
assert.equal(parseInvitePayload(""), null);
process.env.TELEGRAM_BOT_TOKEN = "other-token";
assert.equal(parseInvitePayload(payload), null, "інший токен бота — посилання недійсне");

assert.equal(kyivIso(until), "2026-12-12T18:00+02:00");
assert.equal(kyivIso(Date.parse("2026-07-01T12:30:00Z")), "2026-07-01T15:30+03:00");
assert.equal(Date.parse(kyivIso(until)), until);
assert.equal(kyivTime(until), "12.12, 18:00");
assert.equal(describeUser({ id: 1, first_name: "Іван", username: "ivan" }), "Іван (@ivan), ID 1");
assert.equal(describeUser({ id: 2 }), "Без імені, ID 2");

console.log("guest.js: all checks passed");

const { hoursFromNow } = await import("./guest.js");
const h = hoursFromNow(6);
assert.equal(h % 60_000, 0, "округлено до хвилини");
assert.ok(h >= Date.now() + 6 * 3_600_000 && h < Date.now() + 6 * 3_600_000 + 60_000);
assert.equal(Date.parse(kyivIso(h)), h, "час у таблиці без втрати секунд");
console.log("hoursFromNow: ok");
