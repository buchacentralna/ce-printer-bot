import crypto from "node:crypto";

const TZ = "Europe/Kyiv";
export const GUEST_HOURS = [3, 6, 12, 24];
export const GUEST_LIMITS = [1, 3, 10, 0]; // скільки людей зайде за посиланням, 0 — без ліміту

// Посилання не зберігається ніде: час, години й ліміт людей підписані токеном бота,
// тому підробити або продовжити його без токена не можна.
function sign(exp) {
  return crypto
    .createHmac("sha256", process.env.TELEGRAM_BOT_TOKEN ?? "")
    .update(`invite:${exp}`)
    .digest("base64url")
    .slice(0, 16);
}

/** Кінець доступу через N годин, округлений угору до хвилини, щоб у повідомленнях був рівний час */
export function hoursFromNow(hours) {
  return Math.ceil((Date.now() + hours * 3_600_000) / 60_000) * 60_000;
}

/**
 * Нове посилання: створене зараз (з точністю до секунди), діє `hours` годин для `limit` людей (0 — без ліміту).
 * Час створення потрібен, щоб посилання, видане до «Забрати доступ», не повертало доступ.
 * Payload для t.me/<bot>?start=... (дозволені лише A-Z a-z 0-9 _ -, до 64 символів).
 */
export function makeInvite(hours, limit = 0, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000) * 1000;
  const body = `${(issuedAt / 1000).toString(36)}_${hours}${limit ? `_${limit}` : ""}`;
  return { issuedAt, until: issuedAt + hours * 3_600_000, payload: `g${body}_${sign(body)}` };
}

/** "6 25" з команди /invite → {hours: 6, limit: 25}; обидва числа 1–99, інакше null */
export function parseInviteArgs(text) {
  const m = /^([1-9]\d?)\s+([1-9]\d?)$/.exec(text.trim());
  return m && { hours: Number(m[1]), limit: Number(m[2]) };
}

/** @returns {{id: string, issuedAt: number, until: number, limit: number}|null} null, якщо payload не наш або підроблений */
export function parseInvitePayload(payload) {
  const m = /^g(([0-9a-z]+)_(\d{1,2})(?:_(\d{1,2}))?)_([\w-]{16})$/.exec(payload ?? "");
  if (!m) return null;
  const [, id, issued, hours, limit = 0, signature] = m;
  if (!crypto.timingSafeEqual(Buffer.from(sign(id)), Buffer.from(signature))) return null;
  const issuedAt = parseInt(issued, 36) * 1000;
  return { id, issuedAt, until: issuedAt + Number(hours) * 3_600_000, limit: Number(limit) };
}

/** "2026-12-12T18:00:00+02:00" — і людині в таблиці зрозуміло, і Date.parse читає */
export function kyivIso(ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    })
      .formatToParts(new Date(ms))
      .map(({ type, value }) => [type, value]),
  );
  const offset = p.timeZoneName.replace("GMT", "") || "Z";
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`;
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
