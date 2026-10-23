import type {
  Event,
  EventStatus,
} from "../types/event";

import type {
  Promotion,
  PromotionStatus,
} from "../types/promotion";

function parseLocalDateTime(
  date: string,
  time?: string,
  endOfDay = false
): Date | null {
  const [
    year,
    month,
    day,
  ] = date
    .split("-")
    .map(Number);

  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return null;
  }

  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  let milliseconds = 0;

  if (time) {
    const [
      parsedHours,
      parsedMinutes,
    ] = time
      .split(":")
      .map(Number);

    if (
      Number.isFinite(parsedHours)
    ) {
      hours = parsedHours;
    }

    if (
      Number.isFinite(parsedMinutes)
    ) {
      minutes = parsedMinutes;
    }
  } else if (endOfDay) {
    hours = 23;
    minutes = 59;
    seconds = 59;
    milliseconds = 999;
  }

  const result = new Date(
    year,
    month - 1,
    day,
    hours,
    minutes,
    seconds,
    milliseconds
  );

  if (
    Number.isNaN(
      result.getTime()
    )
  ) {
    return null;
  }

  return result;
}

export function getEffectiveEventStatus(
  event: Event,
  now = new Date()
): EventStatus {
  if (
    event.eventStatus ===
    "cancelled"
  ) {
    return "cancelled";
  }

  const startAt =
    parseLocalDateTime(
      event.startDate,
      event.startTime,
      false
    );

  const effectiveEndDate =
    event.endDate ??
    event.startDate;

  const endAt =
    parseLocalDateTime(
      effectiveEndDate,
      event.endTime,
      true
    );

  if (!startAt) {
    return event.eventStatus;
  }

  if (
    now.getTime() <
    startAt.getTime()
  ) {
    return "upcoming";
  }

  if (
    endAt &&
    now.getTime() >
      endAt.getTime()
  ) {
    return "completed";
  }

  return "ongoing";
}

export function getEffectivePromotionStatus(
  promotion: Promotion,
  now = new Date()
): PromotionStatus {
  if (
    promotion.status ===
      "draft" ||
    promotion.status ===
      "archived"
  ) {
    return promotion.status;
  }

  const hasDates =
    Boolean(
      promotion.startDate
    ) ||
    Boolean(
      promotion.endDate
    );

  if (!hasDates) {
    return promotion.status;
  }

  const startAt =
    promotion.startDate
      ? parseLocalDateTime(
          promotion.startDate,
          undefined,
          false
        )
      : null;

  const endAt =
    promotion.endDate
      ? parseLocalDateTime(
          promotion.endDate,
          undefined,
          true
        )
      : null;

  if (
    startAt &&
    now.getTime() <
      startAt.getTime()
  ) {
    return "scheduled";
  }

  if (
    endAt &&
    now.getTime() >
      endAt.getTime()
  ) {
    return "ended";
  }

  return "active";
}