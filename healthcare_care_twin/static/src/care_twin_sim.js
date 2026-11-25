/** @odoo-module **/

/**
 * The day, played out: who goes where, when, and what state each care,
 * dose and room is in at any minute.
 *
 * Before « now », the twin shows what was recorded: a carer walks to a room
 * only for a care or a dose somebody answered, at the time it was answered.
 * After « now », it projects the rest of the day with the staff on shift: the
 * care and the doses still owed go, in time order, to the first carer free
 * on shift; what nobody can reach in time shows late. Nothing here is saved.
 *
 * Times are hours since the local midnight of the day shown.
 */

export const STATUS_COLORS = {
    late: "#e5484d",
    active: "#0f43ff",
    due: "#f5a524",
    done: "#2fa36b",
    planned: "#b8c2d3",
    none: "#dbe6fb",
};

export const FAMILY_COLORS = {
    nurse: "#0f43ff",
    care: "#4f8bff",
    paramedical: "#7a5af8",
    physician: "#0b1f4d",
    housekeeping: "#0e9f8f",
    technical: "#a16207",
    kitchen: "#64748b",
    reception: "#334155",
    activity: "#db2777",
    office: "#475569",
    other: "#64748b",
};

/** Where each family waits between two visits. */
export const FAMILY_HOME = {
    nurse: "wing",
    care: "wing",
    paramedical: "paramedical",
    physician: "care_room",
    housekeeping: "technical",
    technical: "technical",
    kitchen: "kitchen",
    reception: "reception",
    activity: "activity",
    office: "office",
    other: "activity",
};

const ANSWERED_DOSES = new Set(["given", "handed", "refused", "not_taken", "skipped", "not_available", "hospitalized", "away"]);
const GIVEN_DOSES = new Set(["given", "handed"]);
export const DOSE_MINUTES = 2;
const CLEAN_MINUTES = { to_clean: 25, to_prepare: 15 };
const WALK_METRES_PER_HOUR = 1.1 * 3600;
const STATUS_RANK = ["late", "active", "due", "planned", "done", "none"];

function worst(a, b) {
    return STATUS_RANK.indexOf(a) <= STATUS_RANK.indexOf(b) ? a : b;
}

// ------------------------------------------------------------------ statuses

export function careStatus(task, t) {
    if (task.state === "postponed" || task.state === "cancelled") {
        return "closed";
    }
    if (task.state === "completed" || task.state === "not_done") {
        const at = task.performed_at !== false ? task.performed_at : task.end;
        if (t >= at) {
            return task.state === "completed" ? "done" : "not_done";
        }
        if (task.sim && t >= task.sim.start) {
            return "active";
        }
        return t >= task.start ? "due" : "planned";
    }
    if (task.sim) {
        if (t >= task.sim.end) {
            return "done";
        }
        if (t >= task.sim.start) {
            return "active";
        }
    }
    if (t < task.start) {
        return "planned";
    }
    return t < task.end ? "due" : "late";
}

export function doseStatus(dose, t) {
    if (ANSWERED_DOSES.has(dose.status)) {
        if (t >= dose.time) {
            return GIVEN_DOSES.has(dose.status) ? "done" : "not_done";
        }
        if (dose.sim && t >= dose.sim.start) {
            return "active";
        }
        return t >= dose.time - 0.5 ? "due" : "planned";
    }
    if (dose.sim) {
        if (t >= dose.sim.end) {
            return "done";
        }
        if (t >= dose.sim.start) {
            return "active";
        }
    }
    if (t < dose.time - 0.5) {
        return "planned";
    }
    return t < dose.time + 1 ? "due" : "late";
}

/** The state a bed shows: the worst of its care and doses close to `t`. */
export function residentStatus(tasks, doses, t) {
    let best = "none";
    const fold = (s, start) => {
        if (s === "closed" || s === "not_done") {
            s = "done";
        }
        if (s === "planned" && start - t > 1) {
            return; // more than an hour ahead: not on the board yet
        }
        best = worst(s, best);
    };
    for (const task of tasks) {
        fold(careStatus(task, t), task.start);
    }
    for (const dose of doses) {
        fold(doseStatus(dose, t), dose.time);
    }
    return best;
}

/** The doses of a resident that matter at `t`: due, late, or just given. */
export function doseBadge(doses, t) {
    let badge = null;
    for (const dose of doses) {
        const s = doseStatus(dose, t);
        if (s === "late" || s === "due" || s === "active") {
            badge = worst(s, badge || "planned");
        } else if (s === "done" && !badge) {
            const at = dose.sim ? dose.sim.end : dose.time;
            if (t - at < 0.5) {
                badge = "done";
            }
        }
    }
    return badge;
}

export function roomHousekeeping(room, jobs, t) {
    let state = room.housekeeping || "ready";
    for (const job of jobs) {
        if (job.done_at !== false) {
            if (t >= job.done_at) {
                state = "ready";
            } else if (job.sim && t >= job.sim.start) {
                state = "in_progress";
            }
        } else if (job.sim) {
            if (t >= job.sim.end) {
                state = "ready";
            } else if (t >= job.sim.start) {
                state = "in_progress";
            } else {
                state = job.stage || state;
            }
        }
    }
    return state;
}

// ------------------------------------------------------------------ the plan

/**
 * Build the visits of the day.
 *
 * `geo` comes from the scene: `distance(fromRoomId, toRoomId)` in metres
 * along the corridors (null = the wing station), `roomOrder(roomId)` for
 * rounds walked in room order, `wingOf(roomId)`.
 */
export function planDay(data, geo) {
    const now = data.now === false ? -Infinity : data.now;
    const people = [];
    const byUser = new Map();
    const userNames = new Map(data.users.map((u) => [u.id, u.name]));

    const addPerson = (person) => {
        Object.assign(person, { visits: [], freeAt: person.start, lastRoom: null });
        people.push(person);
        if (person.userId) {
            if (!byUser.has(person.userId)) {
                byUser.set(person.userId, []);
            }
            byUser.get(person.userId).push(person);
        }
        return person;
    };
    for (const shift of data.staff) {
        addPerson({
            id: shift.id, name: shift.name, role: shift.role, family: shift.family,
            start: shift.start, end: shift.end, open: shift.open, userId: shift.user_id,
            sectorId: shift.sector_id,
        });
    }
    const onShift = (p, t, margin = 0) => !p.open && p.start - margin <= t && t < p.end + margin;

    // A user who answered something without a shift on the Planning still
    // walks: a person of their own, on duty around what they did.
    const personOfUser = (userId, t) => {
        const list = byUser.get(userId) || [];
        let person = list.find((p) => onShift(p, t, 0.5)) || list[0];
        if (!person) {
            person = addPerson({
                id: `user-${userId}`, name: userNames.get(userId) || "", role: "", family: "care",
                start: t, end: t, open: false, userId, sectorId: false, extra: true,
            });
        }
        return person;
    };
    const record = (person, item, kind, start, end, projected) => {
        item.sim = { start, end, personId: person.id, projected };
        person.visits.push({ start, end, kind, item, roomId: item.room_id, projected });
        if (person.extra) {
            person.start = Math.min(person.start, start - 0.25);
            person.end = Math.max(person.end, end + 0.25);
        }
    };

    // 1. What was recorded: the visit ends when it was answered.
    for (const task of data.tasks) {
        task.sim = null;
        if ((task.state === "completed" || task.state === "not_done") && task.user_id) {
            const at = task.performed_at !== false ? task.performed_at : task.end;
            record(personOfUser(task.user_id, at), task, "care", at - task.minutes / 60, at, false);
        }
    }
    for (const dose of data.doses) {
        dose.sim = null;
        if (ANSWERED_DOSES.has(dose.status) && dose.user_id) {
            record(personOfUser(dose.user_id, dose.time), dose, "dose", dose.time - DOSE_MINUTES / 60, dose.time, false);
        }
    }
    for (const job of data.housekeeping) {
        job.sim = null;
        if (job.done_at !== false && job.user_id) {
            const minutes = CLEAN_MINUTES[job.stage] || 20;
            record(personOfUser(job.user_id, job.done_at), job, "clean", job.done_at - minutes / 60, job.done_at, false);
        }
    }
    for (const person of people) {
        person.visits.sort((a, b) => a.start - b.start);
        const last = person.visits[person.visits.length - 1];
        if (last) {
            person.freeAt = Math.max(person.freeAt, last.end);
            person.lastRoom = last.roomId;
        }
    }

    // 2. What is still owed, projected with the staff on shift.
    const pending = [];
    for (const task of data.tasks) {
        const open = task.state === "planned" || task.state === "in_progress";
        if (open && task.end > now && task.room_id) {
            pending.push({ kind: "care", item: task, earliest: Math.max(task.start, now), minutes: task.minutes, roomId: task.room_id, userId: task.user_id });
        }
    }
    for (const dose of data.doses) {
        if (dose.status === "due" && dose.time + 1 > now && dose.room_id) {
            pending.push({ kind: "dose", item: dose, earliest: Math.max(dose.time - 0.1, now), minutes: DOSE_MINUTES, roomId: dose.room_id, userId: dose.user_id });
        }
    }
    pending.sort((a, b) => a.earliest - b.earliest
        || (a.kind === b.kind ? 0 : a.kind === "dose" ? -1 : 1)
        || geo.roomOrder(a.roomId) - geo.roomOrder(b.roomId));

    const families = { care: ["care", "nurse"], dose: ["nurse"] };
    for (const job of pending) {
        let candidates;
        if (job.userId) {
            candidates = [personOfUser(job.userId, job.earliest)];
        } else {
            candidates = people.filter((p) => families[job.kind].includes(p.family) && onShift(p, job.earliest));
            if (!candidates.length && job.kind === "dose") {
                candidates = people.filter((p) => p.family === "care" && onShift(p, job.earliest));
            }
        }
        let best = null;
        for (const person of candidates) {
            const walk = geo.distance(person.lastRoom, job.roomId) / WALK_METRES_PER_HOUR;
            const start = Math.max(job.earliest, person.freeAt + walk);
            if (!person.extra && start + job.minutes / 60 > person.end + 0.25) {
                continue;
            }
            const sameWing = person.lastRoom && geo.wingOf(person.lastRoom) === geo.wingOf(job.roomId);
            const score = start - (sameWing ? 0.02 : 0);
            if (!best || score < best.score) {
                best = { person, start, score };
            }
        }
        if (best) {
            const end = best.start + job.minutes / 60;
            record(best.person, job.item, job.kind, best.start, end, true);
            best.person.freeAt = end;
            best.person.lastRoom = job.roomId;
        }
    }

    // 3. The rooms still to clean or prepare, in room order, by the
    // housekeepers on shift.
    const jobs = data.housekeeping
        .filter((j) => j.done_at === false && j.room_id)
        .sort((a, b) => geo.roomOrder(a.room_id) - geo.roomOrder(b.room_id));
    const housekeepers = people.filter((p) => p.family === "housekeeping" && !p.open);
    for (const job of jobs) {
        let best = null;
        for (const person of housekeepers) {
            const walk = geo.distance(person.lastRoom, job.room_id) / WALK_METRES_PER_HOUR;
            const start = Math.max(person.freeAt + walk, person.start + 0.25, now);
            const minutes = CLEAN_MINUTES[job.stage] || 20;
            if (start + minutes / 60 > person.end) {
                continue;
            }
            if (!best || start < best.start) {
                best = { person, start, minutes };
            }
        }
        if (best) {
            const end = best.start + best.minutes / 60;
            record(best.person, job, "clean", best.start, end, true);
            best.person.freeAt = end;
            best.person.lastRoom = job.room_id;
        }
    }

    for (const person of people) {
        person.visits.sort((a, b) => a.start - b.start);
        if (!person.sectorId && person.visits.length) {
            person.homeWing = geo.wingOf(person.visits[0].roomId);
        }
    }
    return { people, now };
}

// ------------------------------------------------------------------ helpers

/**
 * No shift on the Planning that day (or no Planning at all): one carer per
 * wing for the day and the evening, one nurse for the night, so the
 * projection still has somebody to give the care to. Marked `virtual`.
 */
export function virtualStaff(data, label) {
    const wings = data.sectors.filter((s) => data.rooms.some((r) => r.sector_id === s.id)).map((s) => [s.id, s.name]);
    if (!wings.length || data.rooms.some((r) => !r.sector_id)) {
        wings.push([false, ""]);
    }
    const shift = (id, name, family, start, end, sectorId) => ({
        id, name, user_id: false, role: "", family, start, end, sector_id: sectorId, open: false, virtual: true,
    });
    const staff = [];
    for (const [sectorId, name] of wings) {
        staff.push(shift(`virtual-${sectorId || 0}-day`, label(name), "care", 7, 14.5, sectorId));
        staff.push(shift(`virtual-${sectorId || 0}-evening`, label(name), "care", 14.5, 21.5, sectorId));
    }
    staff.push(shift("virtual-night-before", label(""), "nurse", -2.5, 7, false));
    staff.push(shift("virtual-night", label(""), "nurse", 21.5, 31, false));
    return staff;
}

/** Sunrise and sunset in local hours, for a day in Belgium (50.8° N). */
export function sunTimes(day) {
    const date = new Date(`${day}T12:00:00`);
    const dayOfYear = Math.round((date - new Date(date.getFullYear(), 0, 0)) / 86400000);
    const declination = (-23.44 * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10)) * Math.PI) / 180;
    const latitude = (50.8 * Math.PI) / 180;
    const cos = Math.min(1, Math.max(-1, -Math.tan(latitude) * Math.tan(declination)));
    const half = (Math.acos(cos) * 180) / Math.PI / 15 + 0.08;
    const summer = date.getTimezoneOffset() < new Date(date.getFullYear(), 0, 1).getTimezoneOffset();
    const noon = 12.6 + (summer ? 1 : 0);
    return { sunrise: noon - half, sunset: noon + half };
}
