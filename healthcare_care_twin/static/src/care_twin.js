/** @odoo-module **/

import {
    Component, markRaw, onMounted, onPatched, onWillStart, onWillUnmount, useExternalListener, useRef, useState,
} from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { loadJS } from "@web/core/assets";
import { _t } from "@web/core/l10n/translation";
import { CareTwinScene, SITE_OBJECTS } from "./care_twin_scene";
import { DOOR } from "./care_twin_plan";
import { initials } from "./care_twin_people";
import {
    STATUS_COLORS, FAMILY_COLORS, careStatus, doseStatus, residentStatus, roomHousekeeping, sunTimes, virtualStaff,
} from "./care_twin_sim";

const SPEEDS = [1, 6, 60, 240];
const LIVE_REFRESH_MS = 60000;
const TOUR_STOP_MS = 8000;
const CRITICALITY_ORDER = ["critical", "high", "normal", "low"];
const FAMILY_ORDER = [
    "nurse", "care", "paramedical", "physician", "housekeeping", "technical",
    "kitchen", "reception", "activity", "office", "other",
];
const KIND_ICONS = { care: "fa-heartbeat", dose: "fa-medkit", clean: "fa-tint" };
const RECORD_MODELS = {
    care: "healthcare.care.schedule",
    dose: "healthcare.medication.administration",
    clean: "healthcare.staff.task",
};

/** "07:30"; hours outside the day wrap (a night shift from 21:00 to 07:00). */
function hhmm(hours, seconds = false) {
    let total = Math.round(hours * 3600);
    if (total < 0 || total > 86400) {
        total = ((total % 86400) + 86400) % 86400;
    }
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return seconds ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}`;
}

function shiftDay(day, delta) {
    const d = new Date(`${day}T12:00:00`);
    d.setDate(d.getDate() + delta);
    return d.toISOString().slice(0, 10);
}

const hourOfDay = (h) => ((h % 24) + 24) % 24;
const inPeriod = (p, h) => (p.start <= p.end ? h >= p.start && h < p.end : h >= p.start || h < p.end);

function groupBy(list, key) {
    const map = new Map();
    for (const item of list) {
        if (!map.has(item[key])) {
            map.set(item[key], []);
        }
        map.get(item[key]).push(item);
    }
    return map;
}

export class CareTwin extends Component {
    static template = "healthcare_care_twin.CareTwin";
    static props = ["*"];

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.notification = useService("notification");
        this.viewport = useRef("viewport");
        this.tooltip = useRef("tooltip");
        this.speeds = SPEEDS;
        this.colors = STATUS_COLORS;
        this.kindIcons = KIND_ICONS;
        this.hhmm = hhmm;
        this.state = useState({
            loading: true,
            data: null,
            day: false,
            time: 8,
            playing: false,
            live: false,
            speed: 6,
            overlay: "none",
            focus: "overview",
            level: null,
            selection: null,
            panel: false,
            whyOpen: false,
            touring: false,
            version: 0,
            editing: false,
            editSelection: null,
            addOpen: false,
            editDirty: false,
            saving: false,
        });
        this.draft = null;
        this.time = 8;
        this.people = new Map();

        onWillStart(async () => {
            await loadJS("/healthcare_care_twin/static/lib/three/three.min.js");
            await this.load();
        });
        onMounted(() => {
            this.scene = new CareTwinScene(this.viewport.el, {
                onSelect: (pick) => this.select(pick),
                onHover: (pick) => this.hover(pick),
                onInteract: () => this.stopTour(),
                onLevel: (level) => {
                    this.state.level = level;
                },
                onEdit: (event) => this.onEdit(event),
                labels: {
                    zones: this.zoneLabels(), looseWing: _t("Other rooms"), groundFloor: _t("Ground floor"),
                    parking: _t("Car park"), walkway: _t("Walkway"), commonAreas: _t("Common areas"),
                    objects: this.objectLabels, corridor: _t("Corridor"),
                },
            });
            this.scene.onTick((dt) => this.tick(dt));
            this._insets();
            this.panelsObserver = new ResizeObserver(() => this._insets());
            this.panelsObserver.observe(this.viewport.el);
            this._build(this.state.data);
        });
        // The panels change while editing the plan: the camera frames what they leave free.
        onPatched(() => {
            if (this._measure) {
                this._measure = false;
                this._insets();
            }
        });
        useExternalListener(window, "keydown", (ev) => this.onKeydown(ev));
        useExternalListener(window, "keyup", (ev) => this.onKeyup(ev));
        useExternalListener(window, "blur", () => this.scene?.setPanKey(false));
        onWillUnmount(() => {
            this.panelsObserver?.disconnect();
            clearInterval(this.liveTimer);
            clearTimeout(this.tourTimer);
            this.scene?.dispose();
        });
    }

    // ------------------------------------------------------------------ data

    async fetch(day) {
        const data = await this.orm.call("healthcare.care.twin", "get_twin_data", [], { day });
        if (!data.staff.length) {
            data.staff = virtualStaff(data, (wing) => (wing ? _t("%(wing)s team", { wing }) : _t("Night team")));
            data.virtual = true;
        }
        data.sun = sunTimes(data.day);
        data.fetchedAt = Date.now();
        return markRaw(data);
    }

    async load(day = false) {
        this.state.loading = true;
        const data = await this.fetch(day);
        this.stopTour();
        this.hover(null);
        const isToday = data.day === data.today;
        Object.assign(this.state, { day: data.day, selection: null, live: isToday, playing: isToday });
        if (isToday) {
            this.state.speed = 1;
        }
        this.time = isToday && data.now !== false ? data.now : 8;
        this.state.time = this.time;
        this._index(data);
        this.state.data = data;
        if (this.scene) {
            this._build(data);
        }
        this._armLiveRefresh();
        this.state.loading = false;
    }

    /** Same day again, after a change made from the twin: keep time and view. */
    async refresh() {
        if (this.state.editing) {
            return; // the draft of the plan stays on screen
        }
        const data = await this.fetch(this.state.day);
        if (this.state.live && data.now !== false) {
            this.time = data.now;
            this.state.time = this.time;
        }
        this._index(data);
        this.state.data = data;
        this._build(data);
    }

    _index(data) {
        this.index = {
            rooms: new Map(data.rooms.map((r) => [r.id, r])),
            residents: new Map(data.residents.map((r) => [r.id, r])),
            sectors: new Map(data.sectors.map((s) => [s.id, s])),
            staff: new Map(data.staff.map((s) => [s.id, s])),
            residentsByRoom: groupBy(data.residents, "room_id"),
            tasksByResident: groupBy(data.tasks, "resident_id"),
            dosesByResident: groupBy(data.doses, "resident_id"),
            jobsByRoom: groupBy(data.housekeeping, "room_id"),
            fallsByResident: groupBy(data.events.filter((e) => e.kind === "fall"), "resident_id"),
            areas: new Map((data.areas || []).map((a) => [a.id, a])),
            floors: this._floors(data),
            buildings: this._buildingTabs(data),
            levels: this._levels(data),
            // The common building of the sector layout, still drawn by building while no common area is modelled.
            hasHub: data.layout !== "buildings" || !(data.areas || []).length,
        };
        this.timeline = this._timeline(data);
    }

    /** Floor id → the floor with its building's name. */
    _floors(data) {
        const floors = new Map();
        for (const b of data.buildings || []) {
            for (const f of b.floors) {
                floors.set(f.id, { ...f, building: b.name });
            }
        }
        return floors;
    }

    /** By building: one tab per building, with the levels the tour stops at (those with rooms or areas). */
    _buildingTabs(data) {
        if (data.layout !== "buildings") {
            return [];
        }
        const used = new Set([...data.rooms.map((r) => r.floor_id), ...(data.areas || []).map((a) => a.floor_id)]);
        const tabs = data.buildings.map((b) => ({
            key: `building-${b.id}`,
            name: b.name,
            levels: b.floors.filter((f) => used.has(f.id)).map((f) => f.level),
            floors: b.floors.length,
        }));
        const known = new Set(data.buildings.flatMap((b) => b.floors.map((f) => f.id)));
        if (data.rooms.some((r) => !known.has(r.floor_id))) {
            tabs.push({ key: "building-none", name: _t("Other rooms"), levels: [0], floors: 1 });
        }
        return tabs;
    }

    /** By building: the levels of the floor picker, top first; a level keeps the name every building gives it. */
    _levels(data) {
        if (data.layout !== "buildings") {
            return [];
        }
        const names = new Map([[0, new Set()]]);
        for (const b of data.buildings) {
            for (const f of b.floors) {
                if (!names.has(f.level)) {
                    names.set(f.level, new Set());
                }
                names.get(f.level).add(f.name);
            }
        }
        return [...names].sort((a, b) => b[0] - a[0]).map(([level, set]) => ({
            level,
            short: String(level),
            name: set.size === 1 && [...set][0] ? [...set][0] : this.levelName(level),
        }));
    }

    _build(data) {
        this.scene.build(data);
        this.scene.setOverlay(this.state.overlay);
        this.scene.setSelected(this.state.selection);
        this.scene.setTime(this.time, true);
        this.people = new Map(this.scene.plan.people.map((p) => [p.id, p]));
        this.state.level = this.scene.levelCut;
        this.state.version++;
    }

    /** Tell the scene where the panels sit, so it frames what they leave free. */
    _insets() {
        const root = this.viewport.el?.parentElement;
        if (!root || !this.scene) {
            return;
        }
        const box = root.getBoundingClientRect();
        const rect = (selector) => root.querySelector(selector)?.getBoundingClientRect();
        const [top, left, right, bottom] = [".o_ct_top", ".o_ct_leftcol", ".o_ct_rightcol", ".o_ct_timeline"].map(rect);
        this.scene.setInsets({
            top: top ? Math.max(0, top.bottom - box.top) : 0,
            left: left ? Math.max(0, left.right - box.left) : 0,
            right: right ? Math.max(0, box.right - right.left) : 0,
            bottom: bottom ? Math.max(0, box.bottom - bottom.top) : 0,
        });
    }

    _armLiveRefresh() {
        clearInterval(this.liveTimer);
        if (this.state.live) {
            this.liveTimer = setInterval(() => this.state.live && this.refresh(), LIVE_REFRESH_MS);
        }
    }

    _timeline(data) {
        const pct = (h) => Math.min(100, Math.max(0, (h / 24) * 100));
        const periods = [];
        data.periods.forEach((p, i) => {
            const parts = p.start <= p.end ? [[p.start, p.end]] : [[p.start, 24], [0, p.end]];
            for (const [a, b] of parts) {
                periods.push({ key: `${i}-${a}`, name: p.name, left: pct(a), width: pct(b) - pct(a), tone: i % 2 });
            }
        });
        const now = data.now !== false && data.now >= 0 && data.now <= 24 ? pct(data.now) : null;
        const from = data.now === false ? null : Math.max(0, data.now);
        return {
            periods,
            nights: [
                { key: "dawn", left: 0, width: pct(data.sun.sunrise) },
                { key: "dusk", left: pct(data.sun.sunset), width: 100 - pct(data.sun.sunset) },
            ],
            now,
            projection: from !== null && from < 24 ? { left: pct(from), width: 100 - pct(from) } : null,
            marks: data.tasks.filter((x) => x.start >= 0 && x.start <= 24).map((x) => ({ key: x.id, left: pct(x.start) })),
        };
    }

    // ------------------------------------------------------------------ time

    tick(dt) {
        if (!this.state.playing) {
            return;
        }
        let t = this.time + (dt * this.state.speed) / 3600;
        if (t >= 24) {
            t = 24;
            this.state.playing = false;
        }
        this.setTime(t, true);
    }

    setTime(t, fromTick = false) {
        this.time = Math.min(24, Math.max(0, t));
        this.scene?.setTime(this.time);
        // The panels follow at most ten times a second.
        const shown = Math.floor(this.time * 36000);
        if (!fromTick || shown !== this._shown) {
            this._shown = shown;
            this.state.time = this.time;
        }
    }

    togglePlay() {
        if (this.time >= 24) {
            this.setTime(6);
        }
        this.state.playing = !this.state.playing;
        if (!this.state.playing) {
            this.state.live = false;
        }
    }

    rewind() {
        this.state.live = false;
        this.setTime(6);
    }

    setSpeed(speed) {
        this.state.speed = speed;
        if (speed !== 1) {
            this.state.live = false;
        }
    }

    goLive() {
        const data = this.state.data;
        if (data.day !== data.today) {
            this.load(data.today);
            return;
        }
        Object.assign(this.state, { live: true, playing: true, speed: 1 });
        if (data.now !== false) {
            this.setTime(data.now + (Date.now() - data.fetchedAt) / 3.6e6);
        }
        this._armLiveRefresh();
    }

    scrub(ev) {
        const bar = ev.currentTarget;
        const move = (e) => {
            const rect = bar.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            this.state.live = false;
            this.setTime(ratio * 24);
        };
        move(ev);
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
        };
        if (ev.buttons !== 1) {
            return; // a synthetic click: no drag to follow
        }
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
    }

    changeDay(delta) {
        this.load(shiftDay(this.state.day, delta));
    }

    // ----------------------------------------------------------- navigation

    setOverlay(key) {
        this.state.overlay = key;
        this.scene.setOverlay(key);
    }

    focusOverview() {
        this.stopTour();
        this.state.focus = "overview";
        this.scene.setLevel(null, { frame: false });
        this.scene.focusOverview();
    }

    focusSector(sectorId) {
        this.stopTour();
        this.state.focus = sectorId;
        this.scene.focusWing(sectorId);
    }

    focusBuilding(key) {
        this.stopTour();
        this.state.focus = key;
        this.scene.focusBuilding(key);
    }

    focusZones() {
        this.stopTour();
        this.state.focus = "zones";
        this.scene.setLevel(null, { frame: false });
        this.scene.focusZones();
    }

    /** The floor picker: cut the buildings at that level, in the building on screen when there is one. */
    pickLevel(level) {
        this.stopTour();
        const focus = this.state.focus;
        this.scene.setLevel(level, { building: typeof focus === "string" && focus.startsWith("building-") ? focus : null });
    }

    // ------------------------------------------------------------ plan edit

    /** Whoever may change the buildings may lay them out on the plan. */
    get canEditPlan() {
        return Boolean(this.state.data?.can_edit_plan && this.index.buildings.length);
    }

    startEdit() {
        this.stopTour();
        this.hover(null);
        clearInterval(this.liveTimer);
        this._beforeEdit = { playing: this.state.playing, live: this.state.live };
        Object.assign(this.state, {
            editing: true, editSelection: null, editDirty: false, playing: false, live: false, selection: null, panel: false,
        });
        const site = this.state.data.site || {};
        this.draft = {
            buildings: new Map(this.state.data.buildings.map((b) => [b.id, b.plan || null])),
            rooms: new Map(this.state.data.rooms.map((r) => [r.id, r.plan || null])),
            walkway: Number.isFinite(site.walkway) ? site.walkway : null,
            parking: site.parking || null,
            other: site.other || null,
            objects: [...(site.objects || [])],
            areas: new Map(this.state.data.areas.map((a) => [a.id, a.sequence])),
            floors: new Map(this.state.data.buildings.flatMap((b) => b.floors.filter((f) => f.plan).map((f) => [f.id, f.plan]))),
        };
        this.scene.setSelected(null);
        this.scene.setEditing(true);
        this._measure = true;
    }

    /** A press or a drop in the scene while editing. */
    onEdit(event) {
        if (event.type === "select") {
            this._select(event.key);
            return;
        }
        this._changePlan((plan) => {
            if (event.type === "door") {
                this._toggleDoor(plan, event);
            } else if (event.type === "areas") {
                event.ids.forEach((id, i) => plan.areas.set(id, (i + 1) * 10));
            } else if (event.type === "walkway") {
                plan.walkway = event.z;
            } else if (event.type === "room") {
                plan.rooms.set(event.roomId, event.cell);
                if (event.swap) {
                    plan.rooms.set(event.swap.id, event.swap.cell);
                }
            } else {
                this._setPlace(plan, event.key, event.place);
            }
        });
    }

    rotateSelection() {
        const key = this.state.editSelection?.key;
        const place = key && this.scene.rotatedPlace(key);
        if (place) {
            this._changePlan((plan) => this._setPlace(plan, key, place));
        }
    }

    /** What the edit bar says and offers about the selected element. */
    _select(key) {
        const place = key ? this.scene.placeOf(key) : null;
        if (!place) {
            this.state.editSelection = null;
            this.scene.setEditSelection(null);
            return;
        }
        let kind = "building";
        let name = this.scene.buildingViews.get(key)?.name || "";
        if (key === "parking") {
            kind = "parking";
            name = _t("Car park");
        } else if (key.startsWith("object-")) {
            kind = "object";
            name = this.objectLabels[place.kind] || place.kind;
        } else if (key.startsWith("space-")) {
            kind = "space";
            name = this.scene.spaceLabel(key);
        }
        this.state.editSelection = {
            key, kind, name, cols: place.cols, rows: place.rows, w: place.w, d: place.d, type: place.type,
        };
        this.scene.setEditSelection(key);
    }

    get objectLabels() {
        return {
            tree: _t("Tree"), hedge: _t("Hedge"), bench: _t("Bench"), shelter: _t("Shelter"),
            flowerbed: _t("Flower bed"), lamp: _t("Street lamp"), path: _t("Footpath"),
        };
    }

    /** The menu of what can be put on the site, in its order. */
    get objectChoices() {
        const labels = this.objectLabels;
        const icons = {
            tree: "fa-tree", hedge: "fa-pagelines", bench: "fa-minus", shelter: "fa-home",
            flowerbed: "fa-leaf", lamp: "fa-lightbulb-o", path: "fa-road",
        };
        return Object.keys(SITE_OBJECTS).map((kind) => ({ kind, label: labels[kind], icon: icons[kind] }));
    }

    /** The selected building mirrored across its corridor: rooms north go south. */
    mirrorSelection() {
        const key = this.state.editSelection?.key;
        const place = key && this.scene.placeOf(key);
        if (place && this.state.editSelection.kind === "building") {
            this._changePlan((plan) => this._setPlace(plan, key, { ...place, flip: !place.flip }));
        }
    }

    /** More or fewer spots along a row, more or fewer rows. */
    resizeParking(cols, rows) {
        const place = this.scene.placeOf("parking");
        if (!place) {
            return;
        }
        const next = {
            ...place,
            cols: Math.min(60, Math.max(2, place.cols + cols)),
            rows: Math.min(8, Math.max(1, place.rows + rows)),
        };
        if (next.cols !== place.cols || next.rows !== place.rows) {
            this._changePlan((plan) => this._setPlace(plan, "parking", next));
        }
    }

    toggleAdd() {
        this.state.addOpen = !this.state.addOpen;
    }

    /** A new object where the view looks, on the first free ground, and selected. */
    addObject(kind) {
        this.state.addOpen = false;
        const target = this.scene.rig.want.target;
        const place = this.scene.freeSpot(kind, target.x, target.z);
        if (this._changePlan((plan) => plan.objects.push(place))) {
            this._select(`object-${this.draft.objects.length - 1}`);
        }
    }

    /** A floor drawn space by space at the level cut. */
    get drawnLevel() {
        const level = this.state.level;
        return Boolean(this.scene && level !== null && level !== undefined
            && [...this.scene.floorById.values()].some((f) => f.free && f.level === level));
    }

    /** The floor of the selection at the level cut: `{id, free}`, or null. */
    get editFloor() {
        const selection = this.state.editSelection;
        const level = this.state.level;
        return selection && level !== null && level !== undefined ? this.scene.editFloor(selection.key, level) : null;
    }

    /** The floor at the cut drawn space by space from now on: it looks the same, everything moves. */
    freePlan() {
        const floor = this.editFloor;
        const plan = floor && !floor.free && this.scene.freePlanOf(floor.id);
        if (plan) {
            this._changePlan((draft) => draft.floors.set(floor.id, plan));
        }
    }

    /** The floor back along its corridor, laid out by the Explorer. */
    autoPlan() {
        const floor = this.editFloor;
        const key = this.state.editSelection?.key;
        if (floor?.free) {
            const building = key.startsWith("space-") ? this.scene.buildingOfSpace(key) : key;
            this._select(null);
            if (this._changePlan((draft) => draft.floors.delete(floor.id))) {
                this._select(building);
            }
        }
    }

    /** One metre more or less to the selected space, its west and north walls staying. */
    resizeSpace(dw, dd) {
        const key = this.state.editSelection?.key;
        const place = key && this.scene.placeOf(key);
        if (!place?.doors) {
            return;
        }
        const w = Math.min(200, Math.max(1, place.w + dw));
        const d = Math.min(200, Math.max(1, place.d + dd));
        if (w === place.w && d === place.d) {
            return;
        }
        const keep = (door) => {
            const room = Math.max(0, ((door.side === "n" || door.side === "s" ? w : d) - DOOR) / 2);
            return { ...door, at: Math.max(-room, Math.min(room, door.at)) };
        };
        this._changePlan((plan) => this._setPlace(plan, key, {
            ...place, w, d, x: place.x + (w - place.w) / 2, z: place.z + (d - place.d) / 2, doors: place.doors.map(keep),
        }));
    }

    /** A corridor next to the selected space, selected. */
    addCorridor() {
        const key = this.state.editSelection?.key;
        const floor = this.editFloor;
        if (!floor?.free) {
            return;
        }
        const near = key.startsWith("space-") ? this.scene.placeOf(key) : null;
        const space = this.scene.freeSpaceSpot(floor.id, 2, 6, near);
        let index = 0;
        if (this._changePlan((plan) => {
            const spaces = plan.floors.get(floor.id).spaces;
            index = spaces.push(space) - 1;
        })) {
            this._select(`space-${floor.id}-${index}`);
        }
    }

    /** A door where the double-click was, or the door there closed. */
    _toggleDoor(plan, { key, side, at }) {
        const place = this.scene.placeOf(key);
        const doors = place.doors.filter((door) => door.side !== side || Math.abs(door.at - at) >= DOOR);
        if (doors.length === place.doors.length && doors.length < 8) {
            doors.push({ side, at });
        }
        this._setPlace(plan, key, { ...place, doors });
    }

    deleteSelection() {
        const key = this.state.editSelection?.key;
        if (key && this.state.editSelection.kind === "space" && this.state.editSelection.type === "corridor") {
            const [, floorId, index] = key.split("-").map(Number);
            this._select(null);
            this._changePlan((plan) => plan.floors.get(floorId).spaces.splice(index, 1));
            return;
        }
        if (!key || this.state.editSelection.kind !== "object") {
            return;
        }
        const index = Number(key.slice("object-".length));
        this._select(null);
        this._changePlan((plan) => plan.objects.splice(index, 1));
    }

    /** Every place back to the automatic layout. */
    autoLayout() {
        // The order of the common areas is not a place: it stays.
        this.draft = {
            buildings: new Map(), rooms: new Map(), walkway: null, parking: null, other: null, objects: [],
            areas: this.draft.areas, floors: this.draft.floors,
        };
        this._select(null);
        this._build(this._draftData());
        this.state.editDirty = true;
    }

    cancelEdit() {
        this._leaveEdit();
        this._build(this.state.data);
        this._resumeAfterEdit();
    }

    async saveEdit() {
        if (this.state.saving) {
            return;
        }
        const d = this.draft;
        const data = this.state.data;
        this.state.saving = true;
        try {
            await this.orm.call("healthcare.care.twin", "save_twin_plan", [{
                buildings: data.buildings.map((b) => ({ id: b.id, place: d.buildings.get(b.id) || false })),
                rooms: data.rooms.map((r) => ({ id: r.id, cell: d.rooms.get(r.id) || false })),
                areas: data.areas.filter((a) => d.areas.get(a.id) !== a.sequence)
                    .map((a) => ({ id: a.id, sequence: d.areas.get(a.id) })),
                floors: data.buildings.flatMap((b) => b.floors.map((f) => ({ id: f.id, plan: d.floors.get(f.id) || false }))),
                site: {
                    walkway: d.walkway ?? false, parking: d.parking || false, other: d.other || false, objects: d.objects,
                },
            }]);
        } finally {
            this.state.saving = false;
        }
        this._leaveEdit();
        this.notification.add(_t("The plan is saved."), { type: "success" });
        await this.refresh();
        this._resumeAfterEdit();
    }

    /** Keys reach the view only when nothing else is typing or open over it. */
    _keysForView(ev) {
        return this.scene && !ev.target.closest?.("input, textarea, select, [contenteditable]")
            && !document.querySelector(".modal, .o_dialog");
    }

    onKeydown(ev) {
        if (!this._keysForView(ev)) {
            return;
        }
        const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (ev.key === " " || ev.key === "Control" || ev.key === "Meta") {
            if (ev.key === " ") {
                ev.preventDefault(); // neither scroll nor press the focused button
            }
            this.scene.setPanKey(true);
        } else if (arrows[ev.key]) {
            ev.preventDefault();
            const [x, y] = arrows[ev.key];
            const key = this.state.editing && this.state.editSelection?.key;
            if (key && !ev.shiftKey) {
                // The selection moves a metre (five with Ctrl), clashes refused as for a drag.
                if (!ev.repeat || performance.now() - (this._nudgedAt || 0) > 120) {
                    this._nudgedAt = performance.now();
                    const step = ev.ctrlKey || ev.metaKey ? 5 : 1;
                    const place = this.scene.nudgedPlace(key, x * step, y * step);
                    if (place) {
                        this._changePlan((plan) => this._setPlace(plan, key, place));
                    }
                }
            } else if (ev.shiftKey) {
                this.scene.turnBy(x * 40, y * 30);
            } else {
                this.scene.panBy(-x * 60, -y * 60);
            }
            this.scene.onInteract?.();
        } else if (["+", "=", "PageUp"].includes(ev.key)) {
            ev.preventDefault();
            this.scene.zoomBy(-1);
        } else if (["-", "_", "PageDown"].includes(ev.key)) {
            ev.preventDefault();
            this.scene.zoomBy(1);
        } else if (this.state.editing && (ev.key === "r" || ev.key === "R") && !ev.ctrlKey && !ev.metaKey) {
            ev.preventDefault();
            this.rotateSelection();
        } else if (this.state.editing && (ev.key === "Delete" || ev.key === "Backspace")) {
            ev.preventDefault();
            this.deleteSelection();
        } else if (this.state.editing && ev.key === "Escape") {
            this.onEdit({ type: "select", key: null });
        }
    }

    onKeyup(ev) {
        if (ev.key === " " || ev.key === "Control" || ev.key === "Meta") {
            if (ev.key === " " && this._keysForView(ev)) {
                ev.preventDefault();
            }
            this.scene?.setPanKey(false);
        }
    }

    /**
     * A change of the plan, from where everything stands now: the first one
     * fixes the automatic places too. Two things too close: undone, and said.
     */
    _changePlan(apply) {
        const before = this.draft;
        const now = this.scene.planNow();
        const plan = {
            buildings: new Map(now.buildings.filter((b) => b.id).map((b) => [b.id, b.place])),
            rooms: new Map(now.rooms.map((r) => [r.id, r.cell])),
            walkway: now.walkway,
            parking: now.parking,
            other: now.buildings.find((b) => !b.id)?.place || null,
            objects: now.objects,
            areas: new Map(before.areas),
            floors: new Map(now.floors.map((f) => [f.id, f.plan])),
        };
        apply(plan);
        this.draft = plan;
        this._build(this._draftData());
        const clash = this.scene.conflicts();
        if (clash) {
            this.draft = before;
            this._build(this._draftData());
            const message = clash.code === "lift"
                ? _t("The lift of %(floor)s must stay inside a room or a corridor.", clash)
                : clash.code === "exit"
                    ? _t("The ground floor of %(building)s needs a door to the outside.", clash)
                    : _t("%(a)s would overlap %(b)s.", clash);
            this.notification.add(message, { type: "warning" });
            return false;
        }
        this.state.editDirty = true;
        const key = this.state.editSelection?.key;
        if (key) {
            this._select(key); // its size or its name may have changed
        }
        return true;
    }

    _setPlace(plan, key, place) {
        if (key === "parking") {
            plan.parking = place;
        } else if (key.startsWith("object-")) {
            plan.objects[Number(key.slice("object-".length))] = place;
        } else if (key.startsWith("space-")) {
            const [, floorId, index] = key.split("-").map(Number);
            plan.floors.get(floorId).spaces[index] = place;
        } else if (key === "building-none") {
            plan.other = place;
        } else {
            plan.buildings.set(Number(key.slice("building-".length)), place);
        }
    }

    /** The data of the day with the places of the draft. */
    _draftData() {
        const data = this.state.data;
        const d = this.draft;
        return markRaw({
            ...data,
            buildings: data.buildings.map((b) => ({
                ...b, plan: d.buildings.get(b.id) || false,
                floors: b.floors.map((f) => ({ ...f, plan: d.floors.get(f.id) || false })),
            })),
            rooms: data.rooms.map((r) => ({ ...r, plan: d.rooms.get(r.id) || false })),
            // Sorted by the draft's order; the scene groups them by floor, keeping it.
            areas: data.areas.map((a) => ({ ...a, sequence: d.areas.get(a.id) ?? a.sequence }))
                .sort((x, y) => x.sequence - y.sequence), // stable: equal sequences keep the server order
            site: { walkway: d.walkway, parking: d.parking, other: d.other, objects: d.objects },
        });
    }

    _leaveEdit() {
        this.draft = null;
        Object.assign(this.state, { editing: false, editSelection: null, editDirty: false, addOpen: false });
        this.scene.setEditing(false);
        this._measure = true;
    }

    _resumeAfterEdit() {
        if (this._beforeEdit?.live) {
            this.goLive();
        } else if (this._beforeEdit?.playing) {
            this.state.playing = true;
        }
    }

    togglePanel(name) {
        this.state.panel = this.state.panel === name ? false : name;
    }

    select(pick, fly = false) {
        this.state.selection = pick ? { kind: pick.kind, id: pick.id } : null;
        if (pick && this.state.panel === "findings") {
            this.state.panel = false;
        }
        this.scene.setSelected(this.state.selection);
        if (pick && fly) {
            this.stopTour();
            if (pick.kind === "room") {
                this.scene.focusRoom(pick.id);
            } else if (pick.kind === "area") {
                this.scene.focusArea(pick.id);
            } else {
                this.scene.focusPerson(pick.id);
            }
        }
    }

    follow(personId) {
        this.stopTour();
        this.scene.focusPerson(personId);
    }

    openFinding(item) {
        if (item.personId) {
            this.select({ kind: "person", id: item.personId }, true);
        } else if (item.roomId) {
            this.select({ kind: "room", id: item.roomId }, true);
        }
    }

    /** Camera tour: the whole house, then each wing and the common building, or each building floor by floor. */
    toggleTour() {
        if (this.state.touring) {
            this.stopTour();
            return;
        }
        const data = this.state.data;
        const overview = ["overview", () => {
            this.scene.setLevel(null, { frame: false });
            this.scene.focusOverview();
        }];
        const zones = ["zones", () => {
            this.scene.setLevel(null, { frame: false });
            this.scene.focusZones();
        }];
        const buildings = this.index.buildings;
        const stops = buildings.length
            ? [
                overview,
                ...buildings.flatMap((b) => [
                    [b.key, () => this.scene.focusBuilding(b.key, { whole: true })],
                    ...(b.floors > 1 ? b.levels.map((level) => [b.key, () => this.scene.focusFloor(b.key, level)]) : []),
                ]),
                ...(this.index.hasHub ? [zones] : []),
            ]
            : [overview, ...data.sectors.map((s) => [s.id, () => this.scene.focusWing(s.id)]), zones];
        this.state.touring = true;
        this.scene.autoOrbit = true;
        let i = 0;
        const next = () => {
            const [focus, go] = stops[i % stops.length];
            this.state.focus = focus;
            go();
            i++;
            this.tourTimer = setTimeout(next, TOUR_STOP_MS);
        };
        next();
        if (!this.state.playing) {
            Object.assign(this.state, { playing: true, live: false, speed: Math.max(this.state.speed, 60) });
        }
    }

    stopTour() {
        if (!this.state.touring) {
            return;
        }
        clearTimeout(this.tourTimer);
        this.state.touring = false;
        if (this.scene) {
            this.scene.autoOrbit = false;
        }
    }

    hover(pick) {
        const el = this.tooltip.el;
        if (!el) {
            return;
        }
        if (!pick) {
            el.style.display = "none";
            this._hoverKey = null;
            return;
        }
        const key = `${pick.kind}-${pick.id}-${Math.floor(this.time * 60)}`;
        if (key !== this._hoverKey) {
            this._hoverKey = key;
            const lines = (pick.kind === "person" ? this.personLines(pick.id)
                : pick.kind === "area" ? this.areaLines(pick.id) : this.roomLines(pick.id)).filter(Boolean);
            el.replaceChildren(...lines.map((text, i) => {
                const line = document.createElement(i ? "span" : "strong");
                line.textContent = text;
                return line;
            }));
        }
        el.style.display = "block";
        el.style.transform = `translate(${Math.round(pick.x + 14)}px, ${Math.round(pick.y + 14)}px)`;
    }

    // ------------------------------------------------------------- records

    openRecord(model, id) {
        if (!model || !id) {
            return;
        }
        this.action.doAction({
            type: "ir.actions.act_window",
            res_model: model,
            res_id: id,
            views: [[false, "form"]],
            target: "new",
        }, { onClose: () => this.refresh() });
    }

    openItem(item) {
        this.openRecord(RECORD_MODELS[item.kind], item.id);
    }

    openResident(residentId) {
        this.action.doAction({
            type: "ir.actions.act_window",
            res_model: "res.partner",
            res_id: residentId,
            views: [[false, "form"]],
            target: "current",
        });
    }

    openRoom(roomId) {
        this.action.doAction({
            type: "ir.actions.act_window",
            res_model: "healthcare.room",
            res_id: roomId,
            views: [[false, "form"]],
            target: "current",
        });
    }

    // -------------------------------------------------------------- labels

    zoneLabels() {
        return {
            reception: _t("Reception"),
            office: _t("Administration"),
            care_room: _t("Care room"),
            paramedical: _t("Paramedical"),
            activity: _t("Lounge"),
            restaurant: _t("Restaurant"),
            kitchen: _t("Kitchen"),
            technical: _t("Technical"),
        };
    }

    levelName(level) {
        if (!level) {
            return _t("Ground floor");
        }
        return level > 0 ? _t("Floor %s", level) : _t("Basement %s", -level);
    }

    /** "Building A · Ground floor" */
    areaPlace(area) {
        const floor = this.index.floors.get(area.floor_id);
        return floor ? `${floor.building} · ${floor.name || this.levelName(floor.level)}` : "";
    }

    familyLabel(family) {
        const labels = {
            nurse: _t("Nurses"),
            care: _t("Care assistants"),
            paramedical: _t("Paramedical"),
            physician: _t("Physicians"),
            housekeeping: _t("Housekeeping"),
            technical: _t("Technical"),
            kitchen: _t("Kitchen"),
            reception: _t("Reception"),
            activity: _t("Activities"),
            office: _t("Administration"),
        };
        return labels[family] || _t("Other staff");
    }

    statusLabel(status, kind = "care") {
        if (kind === "clean" && status === "active") {
            return _t("In progress");
        }
        return {
            late: _t("Late"), active: _t("In care"), due: _t("Due now"), done: _t("Done"),
            planned: _t("Planned"), not_done: _t("Not done"), closed: _t("Postponed"),
        }[status] || "";
    }

    housekeepingLabel(state) {
        return { to_clean: _t("To clean"), to_prepare: _t("To prepare"), in_progress: _t("Cleaning in progress") }[state] || "";
    }

    criticalityLabel(key) {
        return { critical: _t("Critical"), high: _t("High"), normal: _t("Normal"), low: _t("Low") }[key];
    }

    roomName(roomId) {
        return this.index.rooms.get(roomId)?.name || "";
    }

    residentName(residentId) {
        return this.index.residents.get(residentId)?.name || "";
    }

    personRole(person) {
        if (person.extra) {
            return _t("No shift on the Planning");
        }
        return `${person.role || this.familyLabel(person.family)} · ${hhmm(person.start)}–${hhmm(person.end)}`;
    }

    visitText(visit) {
        const room = this.roomName(visit.roomId);
        if (visit.kind === "clean") {
            return _t("Housekeeping, room %(room)s", { room });
        }
        const what = visit.kind === "dose" ? visit.item.name || _t("Medicine") : visit.item.name;
        return _t("%(what)s for %(resident)s, room %(room)s", {
            what, resident: this.residentName(visit.item.resident_id), room,
        });
    }

    activityText(person) {
        const activity = this.scene?.activity(person.id, this.time);
        if (!activity) {
            return "";
        }
        switch (activity.state) {
            case "off":
                return _t("Off duty");
            case "open":
                return _t("Post to fill");
            case "home":
                return activity.home.wing ? _t("At the nurse station") : _t("On duty");
            case "walk":
                return activity.visit ? _t("On the way: %(visit)s", { visit: this.visitText(activity.visit) }) : _t("Walking");
            default:
                return this.visitText(activity.visit);
        }
    }

    personLines(personId) {
        const person = this.people.get(personId);
        if (!person) {
            return [];
        }
        return [person.name || this.familyLabel(person.family), this.personRole(person), this.activityText(person)];
    }

    roomLines(roomId) {
        const room = this.index.rooms.get(roomId);
        if (!room) {
            return [];
        }
        const residents = this.index.residentsByRoom.get(roomId) || [];
        let late = 0;
        for (const r of residents) {
            late += (this.index.tasksByResident.get(r.id) || []).filter((x) => careStatus(x, this.time) === "late").length;
            late += (this.index.dosesByResident.get(r.id) || []).filter((d) => doseStatus(d, this.time) === "late").length;
        }
        return [
            _t("Room %(room)s", { room: room.name }),
            residents.map((r) => r.name).join(" · ") || _t("Free room."),
            late ? _t("%(count)s late", { count: late }) : "",
        ];
    }

    areaLines(areaId) {
        const area = this.index.areas.get(areaId);
        if (!area) {
            return [];
        }
        const here = this.scene?.areaPeople(areaId, this.time).length || 0;
        return [
            area.name,
            [area.kind_label, this.areaPlace(area)].filter(Boolean).join(" · "),
            here ? _t("%(count)s here now", { count: here }) : "",
        ];
    }

    // ------------------------------------------------------------- read-outs

    get statusLegend() {
        return [
            { key: "late", label: _t("To handle") },
            { key: "active", label: _t("In care") },
            { key: "due", label: _t("Due now") },
            { key: "done", label: _t("Done") },
        ];
    }

    get overlays() {
        return [
            { key: "none", label: _t("None") },
            { key: "load", label: _t("Care load") },
            { key: "late", label: _t("Late care") },
            { key: "doses", label: _t("Medicines") },
            { key: "housekeeping", label: _t("Housekeeping") },
            { key: "falls", label: _t("Falls (30 d)") },
        ];
    }

    get dayLabel() {
        const d = new Date(`${this.state.day}T12:00:00`);
        return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
    }

    /** Everything the panels show at the time on the timeline, once per render. */
    get view() {
        const data = this.state.data;
        const t = this.state.time;
        const stats = this.stats(t);
        const findings = this.findings(t);
        const count = findings.reduce((n, g) => n + g.items.length, 0);
        return {
            stats,
            findings,
            urgent: findings.find((g) => g.key === "late")?.items.length || 0,
            findingsLabel: _t("Review %(count)s findings", { count }),
            people: this.peopleLegend(t),
            rounds: this.rounds(t),
            tower: this.state.panel === "tower" ? this.tower(t) : null,
            selected: this.selectedCard(t),
            // Editing, even a single level: picking it is how its rooms move.
            levels: this.index.levels.length > (this.state.editing ? 0 : 1) ? this.index.levels : null,
            forecast: data.now !== false && t > data.now + 1 / 60,
            subtitle: _t("%(house)s · %(rooms)s rooms · %(residents)s residents", {
                house: data.company, rooms: data.rooms.length, residents: stats.residents,
            }),
            teamLabel: _t("Team at %(time)s", { time: hhmm(t) }),
        };
    }

    stats(t) {
        const data = this.state.data;
        const care = { total: 0, done: 0, late: 0, due: 0, notDone: 0, minutesDone: 0, minutesAll: 0 };
        for (const task of data.tasks) {
            const s = careStatus(task, t);
            if (s === "closed") {
                continue;
            }
            care.total++;
            care.minutesAll += task.minutes;
            if (s === "done") {
                care.done++;
                care.minutesDone += task.minutes;
            } else if (s === "late") {
                care.late++;
            } else if (s === "not_done") {
                care.notDone++;
            } else if (s === "due" || s === "active") {
                care.due++;
            }
        }
        const doses = { total: data.doses.length, done: 0, late: 0 };
        for (const dose of data.doses) {
            const s = doseStatus(dose, t);
            if (s === "done") {
                doses.done++;
            } else if (s === "late") {
                doses.late++;
            }
        }
        let present = 0;
        let open = 0;
        for (const s of data.staff) {
            if (s.start <= t && t < s.end) {
                if (s.open) {
                    open++;
                } else {
                    present++;
                }
            }
        }
        return {
            care, doses, present, open,
            late: care.late + doses.late,
            falls: data.events.filter((e) => e.kind === "fall" && e.time <= t).length,
            residents: data.residents.filter((r) => !r.away).length,
            away: data.residents.filter((r) => r.away).length,
        };
    }

    peopleLegend(t) {
        const data = this.state.data;
        const counts = new Map();
        const families = new Set();
        let open = 0;
        for (const s of data.staff) {
            const on = s.start <= t && t < s.end;
            if (s.open) {
                open += on ? 1 : 0;
            } else {
                families.add(s.family);
                if (on) {
                    counts.set(s.family, (counts.get(s.family) || 0) + 1);
                }
            }
        }
        const rows = FAMILY_ORDER.filter((f) => families.has(f)).map((f) => ({
            key: f, label: this.familyLabel(f), color: FAMILY_COLORS[f], count: counts.get(f) || 0,
        }));
        if (data.staff.some((s) => s.open)) {
            rows.push({ key: "open", label: _t("Posts to fill"), color: "#ffffff", count: open, ghost: true });
        }
        return rows;
    }

    rounds(t) {
        const data = this.state.data;
        const share = (items, status) => {
            let done = 0;
            let late = 0;
            for (const x of items) {
                const s = status(x, t);
                if (s === "done" || s === "not_done") {
                    done++;
                } else if (s === "late") {
                    late++;
                }
            }
            return { total: items.length, done, late, pct: items.length ? Math.round((done / items.length) * 100) : 0 };
        };
        const rounds = data.periods.filter((p) => p.code !== "test").map((p) => {
            const tasks = data.tasks.filter((x) => x.state !== "postponed"
                && (x.period ? x.period === p.code : inPeriod(p, hourOfDay(x.start))));
            const rows = CRITICALITY_ORDER.map((c) => ({
                key: c, label: this.criticalityLabel(c), ...share(tasks.filter((x) => x.criticality === c), careStatus),
            })).filter((r) => r.total);
            const doses = data.doses.filter((d) => inPeriod(p, hourOfDay(d.time)));
            if (doses.length) {
                rows.push({ key: "doses", label: _t("Medicines"), ...share(doses, doseStatus) });
            }
            return {
                ...p, rows, size: tasks.length + doses.length,
                started: p.start <= p.end ? t >= p.start : true, current: inPeriod(p, t),
            };
        }).filter((r) => r.size);
        const shown = rounds.filter((r) => r.started || r.current);
        return (shown.length ? shown : rounds).sort((a, b) => b.start - a.start);
    }

    findings(t) {
        const data = this.state.data;
        const order = { critical: 0, high: 1, normal: 2, low: 3 };
        const planned = (time, roomId) => _t("Planned at %(time)s, room %(room)s", { time: hhmm(time), room: this.roomName(roomId) });
        const careItem = (task, kind) => ({
            key: `${kind}-c${task.id}`, kind, roomId: task.room_id, time: task.start,
            title: `${task.name} · ${this.residentName(task.resident_id)}`, detail: planned(task.start, task.room_id),
        });
        const doseItem = (dose, kind) => ({
            key: `${kind}-d${dose.id}`, kind, roomId: dose.room_id, time: dose.time,
            title: `${dose.name || _t("Medicine")} · ${this.residentName(dose.resident_id)}`, detail: planned(dose.time, dose.room_id),
        });

        const late = [
            ...data.tasks.filter((x) => careStatus(x, t) === "late")
                .sort((a, b) => order[a.criticality] - order[b.criticality] || a.start - b.start)
                .map((x) => careItem(x, "late")),
            ...data.doses.filter((d) => doseStatus(d, t) === "late").sort((a, b) => a.time - b.time).map((d) => doseItem(d, "late")),
        ];

        // What the staff on shift cannot reach in time, from now on.
        const forecast = [];
        if (data.now !== false && data.now < 24) {
            for (const task of data.tasks) {
                if ((task.state === "planned" || task.state === "in_progress") && !task.sim
                        && task.end > data.now && careStatus(task, t) !== "late") {
                    forecast.push(careItem(task, "forecast"));
                }
            }
            for (const dose of data.doses) {
                if (dose.status === "due" && !dose.sim && dose.time + 1 > data.now && doseStatus(dose, t) !== "late") {
                    forecast.push(doseItem(dose, "forecast"));
                }
            }
            forecast.sort((a, b) => a.time - b.time);
        }

        const falls = data.events.filter((e) => e.kind === "fall" && e.time >= 0 && e.time <= t).map((e) => {
            const resident = this.index.residents.get(e.resident_id);
            return {
                key: `f${e.id}`, kind: "fall", roomId: resident?.room_id,
                title: _t("Fall · %(resident)s", { resident: resident?.name || "" }),
                detail: [_t("At %(time)s, room %(room)s", { time: hhmm(e.time), room: this.roomName(resident?.room_id) }), e.label]
                    .filter(Boolean).join(" · "),
            };
        });

        const open = data.staff.filter((s) => s.open && s.start <= t && t < s.end).map((s) => ({
            key: `o${s.id}`, kind: "open", personId: s.id,
            title: _t("Post to fill: %(role)s", { role: s.role || this.familyLabel(s.family) }),
            detail: [`${hhmm(s.start)}–${hhmm(s.end)}`, this.index.sectors.get(s.sector_id)?.name].filter(Boolean).join(" · "),
        }));

        const away = data.residents.filter((r) => r.away).map((r) => ({
            key: `a${r.id}`, kind: "away", roomId: r.room_id, title: r.name,
            detail: _t("In hospital, room %(room)s", { room: this.roomName(r.room_id) }),
        }));

        const clean = [];
        for (const room of data.rooms) {
            const state = roomHousekeeping(room, this.index.jobsByRoom.get(room.id) || [], t);
            if (state === "to_clean" || state === "to_prepare") {
                clean.push({
                    key: `h${room.id}`, kind: "clean", roomId: room.id,
                    title: _t("Room %(room)s", { room: room.name }), detail: this.housekeepingLabel(state),
                });
            }
        }

        return [
            { key: "late", label: _t("To handle now"), items: late },
            { key: "forecast", label: _t("Nobody free in time (forecast)"), items: forecast },
            { key: "fall", label: _t("Falls today"), items: falls },
            { key: "open", label: _t("Posts to fill"), items: open },
            { key: "away", label: _t("In hospital"), items: away },
            { key: "clean", label: _t("Rooms to clean or prepare"), items: clean },
        ].filter((g) => g.items.length);
    }

    /** One line per sector: care, medicines and team at the time shown. */
    tower(t) {
        const data = this.state.data;
        const wings = data.sectors.map((s) => ({ id: s.id, key: `sector-${s.id}`, name: s.name }));
        if (data.rooms.some((r) => !r.sector_id)) {
            wings.push({ id: false, key: "sector-none", name: _t("Other rooms") });
        }
        const people = [...this.people.values()];
        return wings.map((w) => {
            const roomIds = new Set(data.rooms.filter((r) => (r.sector_id || false) === w.id).map((r) => r.id));
            const residents = data.residents.filter((r) => roomIds.has(r.room_id));
            const ids = new Set(residents.map((r) => r.id));
            const care = { done: 0, all: 0, late: 0 };
            for (const task of data.tasks) {
                if (ids.has(task.resident_id)) {
                    const s = careStatus(task, t);
                    if (s !== "closed") {
                        care.all++;
                        care.done += s === "done" || s === "not_done" ? 1 : 0;
                        care.late += s === "late" ? 1 : 0;
                    }
                }
            }
            const doses = { done: 0, all: 0, late: 0 };
            for (const dose of data.doses) {
                if (ids.has(dose.resident_id)) {
                    const s = doseStatus(dose, t);
                    doses.all++;
                    doses.done += s === "done" || s === "not_done" ? 1 : 0;
                    doses.late += s === "late" ? 1 : 0;
                }
            }
            const onShift = (p) => p.start <= t && t < p.end;
            // Without a sector of their own (the night): the sector of their first visit.
            const firstSector = (p) => this.index.rooms.get(p.visits[0].roomId)?.sector_id || false;
            const ofWing = (p) => (w.id ? p.sectorId === w.id : false)
                || (!p.sectorId && p.visits.length > 0 && firstSector(p) === w.id);
            const staff = people.filter((p) => !p.open && onShift(p) && ofWing(p)).map((p) => ({
                id: p.id, name: p.name, initials: initials(p.name), color: FAMILY_COLORS[p.family] || FAMILY_COLORS.other,
            }));
            const openPosts = people.filter((p) => p.open && onShift(p) && w.id && p.sectorId === w.id)
                .map((p) => ({ id: p.id, role: p.role || this.familyLabel(p.family) }));
            return {
                ...w,
                residentsLabel: _t("%(count)s residents", { count: residents.filter((r) => !r.away).length }),
                careDone: care.done, careAll: care.all, careLate: care.late,
                careLateLabel: _t("%(count)s late", { count: care.late }),
                doseDone: doses.done, doseAll: doses.all, doseLate: doses.late,
                doseLateLabel: _t("%(count)s late", { count: doses.late }),
                staff, openPosts,
            };
        }).filter((row) => row.careAll || row.doseAll || row.staff.length || row.openPosts.length || row.residentsLabel);
    }

    selectedCard(t) {
        const selection = this.state.selection;
        if (!selection) {
            return null;
        }
        if (selection.kind === "area") {
            return this.areaCard(selection.id, t);
        }
        return selection.kind === "room" ? this.roomCard(selection.id, t) : this.personCard(selection.id, t);
    }

    areaCard(areaId, t) {
        const area = this.index.areas.get(areaId);
        if (!area) {
            return null;
        }
        const people = (this.scene?.areaPeople(areaId, t) || []).map((id) => this.people.get(id)).filter(Boolean)
            .map((p) => ({
                id: p.id, name: p.name || this.familyLabel(p.family), initials: initials(p.name),
                color: FAMILY_COLORS[p.family] || FAMILY_COLORS.other,
            }));
        return {
            kind: "area", area, people,
            place: this.areaPlace(area),
            surface: area.surface ? Math.round(area.surface * 10) / 10 : 0,
            peopleLabel: _t("Here at %(time)s", { time: hhmm(t) }),
        };
    }

    roomCard(roomId, t) {
        const room = this.index.rooms.get(roomId);
        if (!room) {
            return null;
        }
        const who = (item) => (item.sim ? this.people.get(item.sim.personId)?.name || "" : "");
        const residents = (this.index.residentsByRoom.get(roomId) || []).map((r) => {
            const tasks = this.index.tasksByResident.get(r.id) || [];
            const doses = this.index.dosesByResident.get(r.id) || [];
            const items = [
                ...tasks.map((x) => ({ kind: "care", id: x.id, time: x.start, name: x.name, status: careStatus(x, t), item: x })),
                ...doses.map((d) => ({ kind: "dose", id: d.id, time: d.time, name: d.name || _t("Medicine"), status: doseStatus(d, t), item: d })),
            ].filter((x) => x.status !== "closed").sort((a, b) => a.time - b.time).map((x) => ({
                key: `${x.kind}-${x.id}`, kind: x.kind, id: x.id, name: x.name, clock: hhmm(x.time),
                status: x.status, statusLabel: this.statusLabel(x.status), who: who(x.item),
                forecast: Boolean(x.item.sim && x.item.sim.projected),
            }));
            const falls = (this.index.fallsByResident.get(r.id) || []).filter((e) => e.time <= t);
            const summary = r.away
                ? _t("In hospital")
                : [_t("%(count)s care today", { count: tasks.length }), doses.length ? _t("%(count)s medicines", { count: doses.length }) : ""]
                    .filter(Boolean).join(" · ");
            return {
                ...r, items, summary,
                status: r.away ? "none" : residentStatus(tasks, doses, t),
                falls: falls.length,
                fallToday: falls.some((e) => e.time >= 0),
                fallsLabel: _t("%(count)s falls in 30 days", { count: falls.length }),
            };
        });
        const state = roomHousekeeping(room, this.index.jobsByRoom.get(roomId) || [], t);
        const sector = this.index.sectors.get(room.sector_id);
        const housekeeping = state === "ready" ? "" : this.housekeepingLabel(state);
        return {
            kind: "room", room, residents, sector, housekeeping,
            // By building, the building too: "Sector · Building A · Floor 1".
            place: [sector?.name, this.index.buildings.length ? room.building : "", room.floor, housekeeping]
                .filter(Boolean).join(" · "),
        };
    }

    personCard(personId, t) {
        const person = this.people.get(personId);
        if (!person) {
            return null;
        }
        const staff = this.index.staff.get(personId);
        const visits = person.visits.map((v, i) => {
            const status = v.kind === "care" ? careStatus(v.item, t)
                : v.kind === "dose" ? doseStatus(v.item, t)
                : t >= v.end ? "done" : t >= v.start ? "active" : "planned";
            const room = this.roomName(v.roomId);
            return {
                key: `${i}`, kind: v.kind, id: v.item.id, clock: hhmm(v.start), status,
                statusLabel: this.statusLabel(status, v.kind), forecast: v.projected,
                name: v.kind === "clean" ? _t("Housekeeping") : v.kind === "dose" ? v.item.name || _t("Medicine") : v.item.name,
                who: v.kind === "clean"
                    ? _t("Room %(room)s", { room })
                    : `${this.residentName(v.item.resident_id)} · ${_t("Room %(room)s", { room })}`,
            };
        });
        const done = visits.filter((v) => v.status === "done" || v.status === "not_done").length;
        return {
            kind: "person", person, visits,
            title: person.name || this.familyLabel(person.family),
            color: FAMILY_COLORS[person.family] || FAMILY_COLORS.other,
            initials: initials(person.name),
            role: this.personRole(person),
            activity: this.activityText(person),
            visitsLabel: _t("%(done)s of %(count)s visits done", { done, count: visits.length }),
            record: staff && staff.model ? { model: staff.model, id: staff.res_id } : null,
        };
    }
}

registry.category("actions").add("healthcare_care_twin.care_twin", CareTwin);
