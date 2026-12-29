import assert from "node:assert/strict";

process.env.TELEGRAM_BOT_TOKEN = "test-token";
const { makeInvite, parseInvitePayload, hoursFromNow, kyivIso, kyivTime, describeUser, parseInviteArgs } =
  await import("./guest.js");

const now = Date.parse("2026-12-12T10:00:42Z");
const invite = makeInvite(6, 0, now);
assert.match(invite.payload, /^[\w-]{1,64}$/, "Telegram deep-link payload alphabet/length");
assert.equal(invite.issuedAt, Date.parse("2026-12-12T10:00:42Z"), "час створення — до секунди");
assert.equal(invite.until, Date.parse("2026-12-12T16:00:42Z"));
const { id, ...parsed } = parseInvitePayload(invite.payload);
assert.deepEqual(parsed, { issuedAt: invite.issuedAt, until: invite.until, limit: 0 });
const limited = makeInvite(24, 10, now).payload;
assert.match(limited, /^[\w-]{1,64}$/);
assert.equal(parseInvitePayload(limited).limit, 10);
assert.notEqual(parseInvitePayload(limited).id, id);
assert.equal(parseInvitePayload(limited.replace("_10_", "_99_")), null, "більше людей, ніж дозволив адмін");
assert.equal(parseInvitePayload(limited.replace("_10_", "_")), null, "ліміт не можна прибрати");
assert.equal(Date.parse(kyivIso(invite.until)), invite.until, "у таблицю пишеться той самий час");

// Підробка часу, годин або підпису не проходить
const [, iat, hours, sig] = /^g([0-9a-z]+)_(\d+)_(.{16})$/.exec(invite.payload);
assert.equal(parseInvitePayload(`g${iat}_24_${sig}`), null, "довше, ніж видав адмін");
assert.equal(parseInvitePayload(`g${(parseInt(iat, 36) + 86400).toString(36)}_${hours}_${sig}`), null);
assert.equal(parseInvitePayload(invite.payload.slice(0, -1) + (invite.payload.endsWith("A") ? "B" : "A")), null);
assert.equal(parseInvitePayload(undefined), null);
assert.equal(parseInvitePayload(""), null);
assert.equal(parseInvitePayload("g123_abc"), null, "формат без годин не приймається");
process.env.TELEGRAM_BOT_TOKEN = "other-token";
assert.equal(parseInvitePayload(invite.payload), null, "інший токен бота — посилання недійсне");

assert.deepEqual(parseInviteArgs(" 6  25 "), { hours: 6, limit: 25 });
for (const bad of ["6", "0 5", "6 0", "100 5", "6 100", "6 25 1", "a b", "-6 5"]) {
  assert.equal(parseInviteArgs(bad), null, bad);
}

const until = Date.parse("2026-12-12T16:00:00Z");
assert.equal(kyivIso(until), "2026-12-12T18:00:00+02:00");
assert.equal(kyivIso(Date.parse("2026-07-01T12:30:00Z")), "2026-07-01T15:30:00+03:00");
assert.equal(kyivTime(until), "12.12, 18:00");
assert.equal(describeUser({ id: 1, first_name: "Іван", username: "ivan" }), "Іван (@ivan), ID 1");
assert.equal(describeUser({ id: 2 }), "Без імені, ID 2");

const h = hoursFromNow(6);
assert.equal(h % 60_000, 0, "округлено до хвилини");
assert.ok(h >= Date.now() + 6 * 3_600_000 && h < Date.now() + 6 * 3_600_000 + 60_000);
assert.equal(Date.parse(kyivIso(h)), h);

console.log("guest.js: all checks passed");
