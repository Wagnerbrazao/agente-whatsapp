// Adaptador da agenda da unidade.
//
// Hoje a "agenda da unidade" é simulada pelo próprio banco (tabelas Appointment/UnitHours),
// respeitando Unit.agendaMode para reproduzir os três cenários reais:
//   ONLINE         -> consulta e reserva respondem; reserva só é confirmada após sucesso
//   OFFLINE        -> sistema fora do ar: lança AgendaUnavailableError
//   NOT_INTEGRATED -> sem integração: a solicitação fica PENDING para a unidade confirmar
// Para ligar um sistema real, implemente SchedulingAdapter (ex.: HTTP) e troque em getSchedulingAdapter().

import type { Appointment, Service, Unit, UnitHours } from "@prisma/client";
import { prisma } from "../db";
import { fromMinutes, localParts, now, toMinutes, weekdayOf, zonedToUtc } from "../time";

export class AgendaUnavailableError extends Error {
  constructor(message = "Agenda da unidade indisponível no momento") {
    super(message);
    this.name = "AgendaUnavailableError";
  }
}

export class SlotUnavailableError extends Error {
  constructor(message = "Horário não está mais disponível") {
    super(message);
    this.name = "SlotUnavailableError";
  }
}

export type UnitWithHours = Unit & { hours: UnitHours[] };

export type Availability =
  | { integrated: true; slots: string[] }
  | { integrated: false; opensAt: string | null; closesAt: string | null };

export interface BookingRequest {
  unit: UnitWithHours;
  service: Service;
  startsAt: Date;
  customerName: string;
  priceCents: number | null;
  contactId: string;
  conversationId: string | null;
  idempotencyKey: string;
}

export interface SchedulingAdapter {
  getAvailability(unit: UnitWithHours, service: Service, date: string): Promise<Availability>;
  book(req: BookingRequest): Promise<Appointment>;
}

const SLOT_STEP_MIN = 30;
const MIN_LEAD_MIN = 30;

function hoursFor(unit: UnitWithHours, date: string) {
  return unit.hours.find((h) => h.weekday === weekdayOf(date)) ?? null;
}

/** Verifica se o início está dentro do expediente da unidade e no futuro. */
export function isWithinOpeningHours(unit: UnitWithHours, service: Service, startsAt: Date): boolean {
  const local = localParts(startsAt, unit.timezone);
  const h = hoursFor(unit, local.date);
  if (!h) return false;
  const start = toMinutes(local.time);
  return start >= toMinutes(h.opensAt) && start + service.durationMin <= toMinutes(h.closesAt);
}

async function countOverlaps(unitId: string, start: Date, end: Date, db = prisma) {
  return db.appointment.count({
    where: {
      unitId,
      status: { in: ["CONFIRMED", "PENDING"] },
      startsAt: { lt: end },
      endsAt: { gt: start },
    },
  });
}

class InternalUnitAgenda implements SchedulingAdapter {
  async getAvailability(unit: UnitWithHours, service: Service, date: string): Promise<Availability> {
    const h = hoursFor(unit, date);
    if (unit.agendaMode === "OFFLINE") throw new AgendaUnavailableError();
    if (unit.agendaMode === "NOT_INTEGRATED") {
      return { integrated: false, opensAt: h?.opensAt ?? null, closesAt: h?.closesAt ?? null };
    }
    if (!h) return { integrated: true, slots: [] };

    const dayStart = zonedToUtc(date, "00:00", unit.timezone);
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);
    const busy = await prisma.appointment.findMany({
      where: {
        unitId: unit.id,
        status: { in: ["CONFIRMED", "PENDING"] },
        startsAt: { lt: dayEnd },
        endsAt: { gt: dayStart },
      },
      select: { startsAt: true, endsAt: true },
    });
    const earliest = now().getTime() + MIN_LEAD_MIN * 60_000;
    const slots: string[] = [];
    for (let m = toMinutes(h.opensAt); m + service.durationMin <= toMinutes(h.closesAt); m += SLOT_STEP_MIN) {
      const start = zonedToUtc(date, fromMinutes(m), unit.timezone);
      if (start.getTime() < earliest) continue;
      const end = new Date(start.getTime() + service.durationMin * 60_000);
      const overlaps = busy.filter((b) => b.startsAt < end && b.endsAt > start).length;
      if (overlaps < unit.bays) slots.push(fromMinutes(m));
    }
    return { integrated: true, slots };
  }

  async book(req: BookingRequest): Promise<Appointment> {
    const { unit, service, startsAt } = req;
    const endsAt = new Date(startsAt.getTime() + service.durationMin * 60_000);

    const existing = await prisma.appointment.findUnique({ where: { idempotencyKey: req.idempotencyKey } });
    if (existing && (existing.status === "CONFIRMED" || existing.status === "PENDING")) return existing;

    const base = {
      companyId: unit.companyId,
      unitId: unit.id,
      serviceId: service.id,
      contactId: req.contactId,
      conversationId: req.conversationId,
      startsAt,
      endsAt,
      customerName: req.customerName,
      priceCents: req.priceCents,
    };

    const save = (data: { status: Appointment["status"]; externalRef?: string | null; error?: string | null }) =>
      prisma.appointment.upsert({
        where: { idempotencyKey: req.idempotencyKey },
        create: { ...base, ...data, idempotencyKey: req.idempotencyKey },
        update: { ...base, ...data },
      });

    if (unit.agendaMode === "OFFLINE") {
      await save({ status: "FAILED", error: "Agenda da unidade fora do ar" });
      throw new AgendaUnavailableError();
    }
    if (unit.agendaMode === "NOT_INTEGRATED") {
      return save({ status: "PENDING", externalRef: null, error: null });
    }

    // ONLINE: trava por unidade para não estourar a capacidade com reservas simultâneas
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${unit.id}))`;
      const overlaps = await countOverlaps(unit.id, startsAt, endsAt, tx as typeof prisma);
      if (overlaps >= unit.bays) throw new SlotUnavailableError();
      const ref = `AG-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      return tx.appointment.upsert({
        where: { idempotencyKey: req.idempotencyKey },
        create: { ...base, status: "CONFIRMED", externalRef: ref, idempotencyKey: req.idempotencyKey },
        update: { ...base, status: "CONFIRMED", externalRef: ref, error: null },
      });
    });
  }
}

let adapter: SchedulingAdapter = new InternalUnitAgenda();

export function getSchedulingAdapter(): SchedulingAdapter {
  return adapter;
}

/** Só para testes. */
export function setSchedulingAdapter(a: SchedulingAdapter | null) {
  adapter = a ?? new InternalUnitAgenda();
}
