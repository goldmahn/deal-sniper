require("dotenv").config();

const MIN_COMBINED_COOLDOWN_HOURS = 24;
const MS_PER_HOUR = 60 * 60 * 1000;

function parseCombinedHealthCooldownHours(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return MIN_COMBINED_COOLDOWN_HOURS;
  }

  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours < MIN_COMBINED_COOLDOWN_HOURS) {
    return MIN_COMBINED_COOLDOWN_HOURS;
  }

  return hours;
}

function loadHealthAlertsConfig(env = process.env) {
  const enabled = env.HEALTH_ALERTS_ENABLED !== "false";
  // Quiet Telegram is the default operational mode: deals stay independent;
  // health sends at most one combined yellow/red message per rolling window,
  // with no green digest / recovery / routine Telegram traffic.
  const quietTelegram = env.HEALTH_QUIET_TELEGRAM !== "false";
  const combinedHealthCooldownHours = parseCombinedHealthCooldownHours(
    env.HEALTH_COMBINED_COOLDOWN_HOURS
  );

  return {
    enabled,
    quietTelegram,
    dailyDigestHour: Number(env.HEALTH_DAILY_DIGEST_HOUR) || 20,
    warningConsecutive: Number(env.HEALTH_WARNING_CONSECUTIVE) || 3,
    warningCooldownMs:
      (Number(env.HEALTH_WARNING_COOLDOWN_HOURS) || 24) * MS_PER_HOUR,
    criticalCooldownMs:
      (Number(env.HEALTH_CRITICAL_COOLDOWN_MINUTES) || 60) * 60 * 1000,
    combinedHealthCooldownHours,
    combinedHealthCooldownMs: combinedHealthCooldownHours * MS_PER_HOUR,
  };
}

module.exports = {
  loadHealthAlertsConfig,
  parseCombinedHealthCooldownHours,
  MIN_COMBINED_COOLDOWN_HOURS,
};
