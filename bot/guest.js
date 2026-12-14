import crypto from "node:crypto";

const TZ = "Europe/Kyiv";
export const GUEST_HOURS = [3, 6, 12, 24];

// Посилання не зберігається ніде: час кінця підписаний токеном бота,
// тому підробити або продовжити його без токена не можна.
function sign(exp) {
  return crypto
    .createHmac("sha256", process.env.TELEGRAM_BOT_TOKEN ?? "")
    .update(`invite:${exp}`)
    .digest("base64url")
    .slice(0, 16);
}

/** Кінець доступу через N годин, округлений угору до хвилини — у таблицю пишемо час без секунд */
export function hoursFromNow(hours) {
  return Math.ceil((Date.now() + hours * 3_600_000) / 60_000) * 60_000;
}

/** Payload для t.me/<bot>?start=... (дозволені лише A-Z a-z 0-9 _ -, до 64 символів) */
export function makeInvitePayload(untilMs) {
  const exp = Math.floor(untilMs / 1000).toString(36);
  return `g${exp}_${sign(exp)}`;
}

/** @returns {number|null} час кінця дії посилання (ms) або null, якщо payload не наш */
export function parseInvitePayload(payload) {
  const m = /^g([0-9a-z]+)_([\w-]{16})$/.exec(payload ?? "");
  if (!m) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sign(m[1])), Buffer.from(m[2]))) return null;
  return parseInt(m[1], 36) * 1000;
}

/** "2026-12-12T18:00+02:00" — і людині в таблиці зрозуміло, і Date.parse читає */
export function kyivIso(ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    })
      .formatToParts(new Date(ms))
      .map(({ type, value }) => [type, value]),
  );
  const offset = p.timeZoneName.replace("GMT", "") || "Z";
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}${offset}`;
}

/** "12.12, 18:00" для повідомлень */
export function kyivTime(ms) {
  return new Date(ms).toLocaleString("uk-UA", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function describeUser(u) {
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ") || "Без імені";
  return `${name}${u.username ? ` (@${u.username})` : ""}, ID ${u.id}`;
}
