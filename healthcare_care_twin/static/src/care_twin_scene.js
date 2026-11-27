/** @odoo-module **/
/* global THREE */

/**
 * The house in 3D: one wing per sector (a corridor with rooms on both
 * sides), a common building (reception, care room, lounge, restaurant,
 * kitchen…), the garden and the staff car park; the residents in their beds,
 * the staff walking their visits, the light of the hour.
 *
 * When the house models its buildings (`data.layout === "buildings"`), each
 * building is drawn floor by floor instead: the floors stacked, a glass lift
 * at the hub, the rooms on both sides of the corridor, the common areas
 * (cafeteria, restaurant…) as cells at the end of it. `setLevel` cuts the
 * view at one level, so the floors below can be seen.
 *
 * Pure three.js, no Odoo: the component hands it the day's data and the
 * minute to show, the scene draws it. Times are hours since local midnight.
 */

import {
    STATUS_COLORS, FAMILY_COLORS, FAMILY_HOME,
    careStatus, doseStatus, residentStatus, doseBadge, roomHousekeeping, planDay, sunTimes,
} from "./care_twin_sim";
import { labelSprite, makeFigure, poseFigure, makeCart, makeCar, makeTree, initials } from "./care_twin_people";
import {
    TURNED, FloorGrid, boundsOf, doorNear, doorPoint, edgesOf, exitOf, inside, overlaps, spaceAt, wallsOf,
} from "./care_twin_plan";

export { STATUS_COLORS, FAMILY_COLORS };

const ROOM_W = 4;       // along the corridor
const ROOM_D = 4.6;     // depth
const ROOM_W_DEFAULT = ROOM_W;
const ROOM_D_DEFAULT = ROOM_D;
const CORRIDOR = 3;
const WALL_H = 1.15;
const WALL_T = 0.12;
const HUB = 5;          // space before the first room: nurse station
const SLAB = 0.25;      // floor height of the buildings
const ZONE_W = 9;
const ZONE_D = 8;
const ZONES = ["reception", "office", "care_room", "paramedical", "activity", "restaurant", "kitchen", "technical"];
/** Where somebody of the zone stands, from its centre, clear of the furniture. */
const ZONE_POINT = {
    reception: [2, -1.6], office: [0, 0.4], care_room: [-0.8, 0.6], paramedical: [0.4, 0.4],
    activity: [0, 0.6], restaurant: [0, 0.6], kitchen: [0, -1.1], technical: [0, 0.6],
    cafeteria: [0, 0.6], laundry: [0, 0.6], hairdresser: [0, 1.4], chapel: [0, 2.6], other: [0, 0.6],
};
const ZONE_TINTS = {
    reception: "#f7f9fd", office: "#f4f6fb", care_room: "#eef4ff", paramedical: "#f1efff",
    activity: "#fdf2f7", restaurant: "#fbf6ef", kitchen: "#f2f4f7", technical: "#eef1f4",
    cafeteria: "#fdf6ea", laundry: "#eef6f8", hairdresser: "#fbf0f6", chapel: "#f6f3ee", other: "#f4f6fb",
};
/** Buildings mode: the common area each family waits in, first choice first. */
const ZONE_FALLBACK = {
    reception: ["reception", "office"],
    office: ["office", "reception"],
    care_room: ["care_room", "paramedical", "office"],
    paramedical: ["paramedical", "care_room"],
    activity: ["activity", "cafeteria", "restaurant", "chapel"],
    kitchen: ["kitchen", "restaurant", "cafeteria"],
    technical: ["technical", "laundry", "other"],
};
const STOREY = 4.2;     // height of one level of a building
const BHUB = 6;         // hub of a building floor: nurse station, lift
const LIFT_X = 2.2;     // lift shaft, from the hub corner
const LIFT_Z = 2.6;
const AREA_D = 9;       // depth of a building of common areas only
const AREA_MIN = 8;     // width of a common area: from its surface, within these
const AREA_MAX = 30;
const WALK_METRES_PER_HOUR = 1.1 * 3600;
const MIN_WALK = 1 / 240;
const GO_BACK_AFTER = 1 / 6;    // a wait longer than 10 minutes: back to the station
const PARKING_SPOTS = 24;
const SPOT = 2.8;
const LOT_W = (PARKING_SPOTS / 2) * SPOT + 3;
const BAY_D = 14;       // two rows of spots facing each other, and their aisle

/** The car park's spots along a row, its rows and its size: the plan may change the first two. */
function lotSize(p) {
    const cols = Math.min(60, Math.max(2, Math.round(p?.cols || PARKING_SPOTS / 2)));
    const rows = Math.min(8, Math.max(1, Math.round(p?.rows || 2)));
    return { cols, rows, w: cols * SPOT + 3, d: BAY_D * Math.ceil(rows / 2) };
}

/** What the edit mode puts anywhere on the site, with the ground it takes (along x, along z). */
export const SITE_OBJECTS = {
    tree: [2.4, 2.4], hedge: [4, 1], bench: [1.8, 0.8], shelter: [3.2, 2.4],
    flowerbed: [3, 3], lamp: [0.5, 0.5], path: [6, 2],
};
/** Things that may touch a building, the car park or the walkway. */
const OBJECTS_ANYWHERE = new Set(["lamp", "path", "bench"]);
const ROW_D = ROOM_D * 2 + CORRIDOR + 9;   // a row of buildings with rooms, path to the walkway included
const SNAP = 0.5;       // the edit mode moves things by half metres
const snap = (v) => Math.round(v / SNAP) * SNAP;
const LABEL_FONT = "600 40px 'Space Grotesk', 'Segoe UI', Arial, sans-serif";

const smooth = (a, b, x) => {
    const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
};

function hash(text) {
    let h = 0;
    for (const ch of String(text)) {
        h = (h * 31 + ch.charCodeAt(0)) | 0;
    }
    return Math.abs(h);
}

/** A point given in a frame standing at `origin` and turned by `angle` degrees (a quarter turn at a time), in the world. */
function toWorld(origin, angle, x, y, z) {
    const a = THREE.MathUtils.degToRad(angle || 0);
    const c = Math.round(Math.cos(a));
    const s = Math.round(Math.sin(a));
    return new THREE.Vector3(origin.x + x * c + z * s, y, origin.z - x * s + z * c);
}

/** The world rectangle around a rectangle of that frame. */
function rectOf(origin, angle, x0, x1, z0, z1) {
    const corners = [[x0, z0], [x1, z0], [x0, z1], [x1, z1]].map(([x, z]) => toWorld(origin, angle, x, 0, z));
    return {
        minX: Math.min(...corners.map((p) => p.x)),
        maxX: Math.max(...corners.map((p) => p.x)),
        minZ: Math.min(...corners.map((p) => p.z)),
        maxZ: Math.max(...corners.map((p) => p.z)),
    };
}

function boxOf(rect, y0, y1, margin = 0) {
    return new THREE.Box3(
        new THREE.Vector3(rect.minX - margin, y0, rect.minZ - margin),
        new THREE.Vector3(rect.maxX + margin, y1, rect.maxZ + margin)
    );
}

function overlap(r, s, margin) {
    return r.minX - margin < s.maxX && s.minX - margin < r.maxX && r.minZ - margin < s.maxZ && s.minZ - margin < r.maxZ;
}

function floorText(text, height, color = "#b4bfd1") {
    const sprite = labelSprite(text, height, {
        bg: null, fg: color, font: "700 60px 'Space Grotesk', 'Segoe UI', Arial, sans-serif", spacing: 4,
    });
    const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(sprite.scale.x, sprite.scale.y),
        new THREE.MeshBasicMaterial({ map: sprite.material.map, transparent: true, depthWrite: false })
    );
    sprite.material.dispose();
    mesh.rotation.x = -Math.PI / 2;
    return mesh;
}

/** One geometry out of many static ones of the same material: one draw call. */
function mergeGeometries(geometries) {
    let vertices = 0;
    let indices = 0;
    for (const g of geometries) {
        vertices += g.attributes.position.count;
        indices += g.index ? g.index.count : g.attributes.position.count;
    }
    const position = new Float32Array(vertices * 3);
    const normal = new Float32Array(vertices * 3);
    const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
    let vo = 0;
    let io = 0;
    for (const g of geometries) {
        const count = g.attributes.position.count;
        position.set(g.attributes.position.array, vo * 3);
        if (g.attributes.normal) {
            normal.set(g.attributes.normal.array, vo * 3);
        }
        if (g.index) {
            const own = g.index.array;
            for (let k = 0; k < own.length; k++) {
                index[io + k] = own[k] + vo;
            }
            io += own.length;
        } else {
            for (let k = 0; k < count; k++) {
                index[io + k] = vo + k;
            }
            io += count;
        }
        vo += count;
        g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.BufferAttribute(position, 3));
    merged.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
    merged.setIndex(new THREE.BufferAttribute(index, 1));
    merged.computeBoundingSphere();
    return merged;
}

/** Collects static boxes and shapes per material, merged at the end. */
class Batch {
    constructor() {
        this.parts = new Map();
    }

    add(material, geometry, shadow = true) {
        const key = material.uuid + (shadow ? "+" : "-");
        if (!this.parts.has(key)) {
            this.parts.set(key, { material, shadow, geometries: [] });
        }
        this.parts.get(key).geometries.push(geometry);
    }

    box(material, w, h, d, x, y, z, shadow = true) {
        this.add(material, new THREE.BoxGeometry(w, h, d).translate(x, y, z), shadow);
    }

    wall(materials, w, d, x, z, base = SLAB) {
        this.box(materials.wall, w, WALL_H, d, x, base + WALL_H / 2, z);
        this.box(materials.wallCap, w + 0.01, 0.05, d + 0.01, x, base + WALL_H + 0.025, z, false);
    }

    /** Bake whole objects (trees, decoration carts) into the batch. */
    bake(object) {
        object.updateMatrixWorld(true);
        object.traverse((o) => {
            if (o.isMesh) {
                const material = o.material;
                const key = `${material.type}|${material.color.getHexString()}|${material.flatShading ? 1 : 0}|${o.castShadow ? 1 : 0}`;
                if (!this.parts.has(key)) {
                    this.parts.set(key, { material: material.clone(), shadow: o.castShadow, geometries: [] });
                }
                this.parts.get(key).geometries.push(o.geometry.clone().applyMatrix4(o.matrixWorld));
                o.geometry.dispose();
                material.dispose();
            }
        });
    }

    flush(parent) {
        for (const { material, shadow, geometries } of this.parts.values()) {
            const mesh = new THREE.Mesh(mergeGeometries(geometries), material);
            mesh.castShadow = shadow;
            mesh.receiveShadow = true;
            parent.add(mesh);
        }
        this.parts.clear();
    }
}

export class CareTwinScene {
    constructor(container, { onSelect, onHover, onInteract, onLevel, onEdit, labels = {} } = {}) {
        this.container = container;
        this.onSelect = onSelect || (() => {});
        this.onHover = onHover || (() => {});
        this.onInteract = onInteract || (() => {});
        this.onLevel = onLevel || (() => {});
        this.onEdit = onEdit || (() => {});
        this.editing = false;
        this.editSelection = null;
        this.labels = labels;
        this.insets = { left: 0, right: 0, top: 0, bottom: 0 };
        this.overlay = "none";
        this.time = 8;
        this.selected = null;
        this.autoOrbit = false;
        this.levelCut = null;
        this.followLevel = false;
        this.roomViews = new Map();
        this.wingByKey = new Map();
        this.zones = new Map();
        this.zoneByKind = new Map();
        this.areaViews = new Map();
        this.buildingViews = new Map();
        this.floorById = new Map();     // the floors of the buildings mode that are records
        this.floorByKey = new Map();
        this.figures = new Map();

        const renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        container.appendChild(renderer.domElement);
        this.renderer = renderer;

        this.scene = new THREE.Scene();
        this.background = new THREE.Color("#f4f8ff");
        this.scene.background = this.background;
        this.scene.fog = new THREE.Fog("#f4f8ff", 220, 640);
        this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 1500);

        this.hemi = new THREE.HemisphereLight("#ffffff", "#c9d6ee", 1.6);
        this.sun = new THREE.DirectionalLight("#ffffff", 1.6);
        this.sun.castShadow = true;
        this.sun.shadow.mapSize.set(2048, 2048);
        this.sun.shadow.bias = -0.0005;
        this.sun.shadow.normalBias = 0.05;
        this.scene.add(this.hemi, this.sun, this.sun.target);

        this.rig = {
            target: new THREE.Vector3(), radius: 90, theta: -0.6, phi: 0.85,
            want: { target: new THREE.Vector3(), radius: 90, theta: -0.6, phi: 0.85 },
            follow: null,
        };
        this.raycaster = new THREE.Raycaster();
        this.pointer = new THREE.Vector2();
        this.pickables = [];
        this._bindPointer();

        this.resizeObserver = new ResizeObserver(() => this._resize());
        this.resizeObserver.observe(container);
        this._resize();
        this.clock = new THREE.Clock();
        this.tickCallbacks = [];
        this._loop = this._loop.bind(this);
        this.frame = requestAnimationFrame(this._loop);
    }

    // =================================================================== build

    build(data) {
        this._dispose(this.root);
        this.data = data;
        this.root = new THREE.Group();
        this.scene.add(this.root);
        this.roomViews.clear();
        this.wingByKey.clear();
        this.zones.clear();
        this.zoneByKind.clear();
        this.areaViews.clear();
        this.buildingViews.clear();
        this.floorById.clear();
        this.floorByKey.clear();
        this.figures.clear();
        this.pickables = [];
        this.billboards = [];
        this.sunTimes = data.sun || sunTimes(data.day);
        this.buildingsMode = data.layout === "buildings" && Boolean(data.buildings?.length);
        // The common building of before, when no common area is modelled.
        this.hasHub = !this.buildingsMode || !data.areas?.length;
        if (!this.buildingsMode) {
            this.levelCut = null;
            this.followLevel = false;
        }
        this.hubGroup = null;
        this.hubRect = null;
        this.parking = null;
        this.parkingGroup = null;
        this.walkwayStrip = null;
        this.spurs = [];
        this.obstacles = [];
        this.paths = new THREE.Group();
        this.outside = new THREE.Group();
        this.root.add(this.paths, this.outside);

        const M = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
        this.materials = {
            ground: M("#eaf0fa"),
            lawn: M("#dfeadb"),
            path: M("#ffffff", { emissive: "#ffd99a", emissiveIntensity: 0 }),
            asphalt: M("#cfd6e2"),
            slab: M("#ffffff"),
            wall: M("#c7d4ec"),
            wallCap: M("#0b1f4d"),
            bedFrame: M("#8a96aa"),
            pillow: M("#f4f8ff"),
            skin: M("#e8c4a6"),
            desk: M("#0b1f4d"),
            deskTop: M("#ffffff", { emissive: "#ffcf86", emissiveIntensity: 0 }),
            furniture: M("#c7d4ec"),
            wood: M("#c9a27e"),
            blue: M("#4f8bff"),
            navy: M("#0b1f4d"),
            white: M("#ffffff"),
            dark: M("#1b2733"),
            plant: M("#7aae7c", { flatShading: true }),
            bulb: M("#fff4dc", { emissive: "#ffd28a", emissiveIntensity: 0 }),
            line: new THREE.MeshStandardMaterial({ color: "#dbe6fb", emissive: "#ffd99a", emissiveIntensity: 0 }),
            glass: new THREE.MeshStandardMaterial({
                color: "#9fc0ff", roughness: 0.2, transparent: true, opacity: 0.3, depthWrite: false,
            }),
            column: M("#dfe7f5"),
        };

        this.residentsByRoom = this._groupBy(data.residents, "room_id");
        this.tasksByResident = this._groupBy(data.tasks, "resident_id");
        this.dosesByResident = this._groupBy(data.doses, "resident_id");
        this.jobsByRoom = this._groupBy(data.housekeeping, "room_id");
        this.fallsByResident = this._groupBy(data.events.filter((e) => e.kind === "fall"), "resident_id");

        if (this.buildingsMode) {
            this._layoutBuildings();
            // What the paths to the walkway go around: the buildings, the car park, the common building.
            this.obstacles = [
                ...[...this.buildingViews.values()].map((b) => (
                    rectOf(b.origin, b.angle, -1, b.length, -b.depth / 2 - 0.5, b.depth / 2 + 0.5))),
                this.parking && this._lotRect(this.parking),
                this.hubRect,
            ].filter(Boolean);
            this._buildGround();
            this.buildingViews.forEach((b) => this._buildBuilding(b));
            if (this.hasHub) {
                this._buildHub();
            }
        } else {
            this._layout();
            this._buildGround();
            this.wings.forEach((wing) => this._buildWing(wing));
            this._buildHub();
        }
        this._buildOutside();
        this._buildObjects();

        this.geo = {
            distance: (fromRoom, toRoom) => this._pathLength(this._route(
                fromRoom ? { room: fromRoom } : { wing: this.roomViews.get(toRoom)?.wingKey },
                { room: toRoom }
            )),
            roomOrder: (roomId) => this.roomViews.get(roomId)?.order ?? 9999,
            wingOf: (roomId) => this.roomViews.get(roomId)?.wingKey || false,
        };
        this.plan = planDay(data, this.geo);
        this._buildPeople();

        const s = this.site;
        const span = Math.max(s.maxX - s.minX, s.maxZ - s.minZ);
        this.siteCenter = new THREE.Vector3((s.minX + s.maxX) / 2, 0, (s.minZ + s.maxZ) / 2);
        Object.assign(this.sun.shadow.camera, {
            left: -span * 0.75, right: span * 0.75, top: span * 0.75, bottom: -span * 0.75, far: 700,
        });
        this.sun.shadow.camera.updateProjectionMatrix();
        // What the overview frames: the buildings and the car park, not the lawn around them.
        this.overview = this.buildingsMode
            ? [...[...this.buildingViews.values()].map((b) => b.box),
                ...(this.hasHub ? [...this.zones.values()].map((z) => z.box) : []), this.parkingBox]
            : [...this.wings.map((w) => w.box), ...[...this.zones.values()].map((z) => z.box), this.parkingBox];
        this.overview = this.overview.filter(Boolean);
        this._lastMinute = null;
        this._lastLight = null;
        this._applyLevel(false);
        this.setTime(this.time, true);
        this._editMarker();
        if (!this._framed) {
            this._framed = true;
            this.focusOverview(true);
        }
    }

    /** A label that keeps a readable size on screen, between `minPx` and `maxPx` pixels high. */
    _billboard(sprite, minPx, maxPx) {
        this.billboards.push({ sprite, minPx, maxPx, height: sprite.scale.y, ratio: sprite.scale.x / sprite.scale.y });
    }

    _scaleBillboards() {
        if (!this.billboards?.length) {
            return;
        }
        const k = (this.container.clientHeight || 1) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
        const at = new THREE.Vector3();
        for (const b of this.billboards) {
            if (!b.sprite.visible || !b.sprite.parent?.visible) {
                continue;
            }
            b.sprite.getWorldPosition(at);
            const px = (b.height / Math.max(0.1, at.distanceTo(this.camera.position))) * k;
            const height = (b.height * Math.min(b.maxPx, Math.max(b.minPx, px))) / px;
            b.sprite.scale.set(height * b.ratio, height, 1);
        }
    }

    _groupBy(list, key) {
        const map = new Map();
        for (const item of list) {
            if (!map.has(item[key])) {
                map.set(item[key], []);
            }
            map.get(item[key]).push(item);
        }
        return map;
    }

    _layout() {
        const data = this.data;
        const wings = data.sectors.map((s) => ({ key: `sector-${s.id}`, sector: s, rooms: [] }));
        const bySector = new Map(wings.map((w) => [w.sector.id, w]));
        const loose = { key: "sector-none", sector: false, rooms: [] };
        for (const room of data.rooms) {
            (bySector.get(room.sector_id) || loose).rooms.push(room);
        }
        if (loose.rooms.length) {
            wings.push(loose);
        }
        this.wings = wings.filter((w) => w.rooms.length);
        const count = Math.max(1, this.wings.length);
        const cols = Math.max(1, Math.ceil(Math.sqrt(count * 0.8)));
        const lengths = this.wings.map((w) => Math.max(1, Math.ceil(w.rooms.length / 2)) * ROOM_W + HUB);
        const colWidth = Math.max(...lengths, 20) + 12;
        const rowDepth = ROOM_D * 2 + CORRIDOR + 9;
        const rows = Math.ceil(count / cols);
        const hubWidth = ZONES.length * ZONE_W;
        const gridWidth = cols * colWidth;
        const width = Math.max(gridWidth, hubWidth);
        const minX = -width / 2;
        const gridX = minX + (width - gridWidth) / 2;
        const minZ = -(rows * rowDepth) / 2 - 10;
        let order = 0;
        this.wings.forEach((wing, index) => {
            const col = index % cols;
            const row = Math.floor(index / cols);
            wing.length = lengths[index];
            wing.origin = new THREE.Vector3(gridX + col * colWidth + 6, 0, minZ + row * rowDepth + rowDepth / 2);
            for (const room of wing.rooms) {
                room._order = order++;
            }
            this.wingByKey.set(wing.key, wing);
        });
        this.mainZ = minZ + rows * rowDepth + 1;
        this.hubZ = this.mainZ + 3 + ZONE_D / 2;
        this.hubX = -hubWidth / 2;
        this.parkingZ = this.hubZ + ZONE_D / 2 + 7;
        this.site = { minX: minX - 6, maxX: minX + width + 6, minZ: minZ - 4, maxZ: this.parkingZ + 8 };
    }

    /**
     * Buildings mode: every building with its floors. A floor with rooms is a
     * wing (its rooms on both sides of the corridor, its nurse station); the
     * common areas follow as cells at the end of the corridor. The buildings
     * with rooms stand north of the walkway like the wings, those with common
     * areas only south of it, past the car park.
     */
    _layoutBuildings() {
        const data = this.data;
        const site = data.site || {};
        const roomsByFloor = this._groupBy(data.rooms.filter((r) => r.floor_id), "floor_id");
        const areasByFloor = this._groupBy(data.areas || [], "floor_id");
        const known = new Set(data.buildings.flatMap((b) => b.floors.map((f) => f.id)));
        const loose = data.rooms.filter((r) => !known.has(r.floor_id));
        const buildings = data.buildings.map((b) => ({ ...b, key: `building-${b.id}` }));
        if (loose.length) {
            buildings.push({
                id: false, key: "building-none", name: this.labels.looseWing || "—", plan: site.other || false,
                floors: [{ id: false, key: "floor-none", level: 0, name: "", rooms: loose }],
            });
        }
        this.wings = [];
        const sectorFloors = new Map();
        let order = 0;
        for (const b of buildings) {
            const floors = b.floors.map((f) => ({
                ...f,
                key: f.key || `floor-${f.id}`,
                rooms: f.rooms || roomsByFloor.get(f.id) || [],
                areas: f.id ? areasByFloor.get(f.id) || [] : [],
            }));
            if (!floors.some((f) => f.level === 0)) {
                floors.push({ id: false, key: `floor-ground-${b.id}`, level: 0, name: "", rooms: [], areas: [] });
            }
            floors.sort((x, y) => x.level - y.level);
            b.floors = floors;
            b.hasRooms = floors.some((f) => f.rooms.length);
            b.depth = b.hasRooms ? ROOM_D * 2 + CORRIDOR : AREA_D;
            for (const f of floors) {
                f.building = b;
                this._assignCells(f);
                f.cells = f.areas.map((area) => ({
                    area,
                    width: area.surface
                        ? Math.round(Math.min(AREA_MAX, Math.max(AREA_MIN, area.surface / b.depth)) * 2) / 2
                        : ZONE_W,
                }));
                f.length = BHUB + f.slots * ROOM_W + f.cells.reduce((sum, c) => sum + c.width, 0);
                f.free = this._freeFloor(b, f);
                if (f.free) {
                    f.length = f.free.bounds.x1;
                }
                this.floorByKey.set(f.key, f);
                if (f.id) {
                    this.floorById.set(f.id, f);
                }
                if (f.rooms.length) {
                    const wing = { key: f.key, floor: f, building: b, level: f.level, sector: false, rooms: f.rooms };
                    const along = [...f.rooms].sort((x, y) => x._cell.side - y._cell.side || x._cell.slot - y._cell.slot);
                    for (const room of along) {
                        room._order = order++;
                        if (room.sector_id) {
                            const counts = sectorFloors.get(room.sector_id) || new Map();
                            counts.set(f.key, (counts.get(f.key) || 0) + 1);
                            sectorFloors.set(room.sector_id, counts);
                        }
                    }
                    this.wings.push(wing);
                    this.wingByKey.set(wing.key, wing);
                }
            }
            b.length = Math.max(BHUB + 8, ...floors.map((f) => f.length));
            // Its ground in its own frame: the lift end at the origin, the door 2.6 m before it.
            b.local = { x0: -2.6, x1: b.length, z0: -b.depth / 2 - 0.5, z1: b.depth / 2 + 0.5 };
            const drawn = floors.filter((f) => f.free);
            if (drawn.length) {
                // Drawn floors: the ground the spaces take, and the way in of a drawn ground floor.
                const parts = drawn.map((f) => f.free.bounds);
                if (drawn.length < floors.length) {
                    parts.push({ x0: -2.1, x1: b.length - 0.5, z0: -b.depth / 2, z1: b.depth / 2 });
                }
                const ground = floors.find((f) => f.level === 0);
                b.exitLocal = ground?.free ? exitOf(ground.free.spaces, (s) => this._exitRank(ground, s)) : null;
                if (b.exitLocal) {
                    const e = b.exitLocal.exit;
                    parts.push({ x0: e.x, x1: e.x, z0: e.z, z1: e.z });
                }
                b.local = {
                    x0: Math.min(...parts.map((r) => r.x0)) - 0.5, x1: Math.max(...parts.map((r) => r.x1)) + 0.5,
                    z0: Math.min(...parts.map((r) => r.z0)) - 0.5, z1: Math.max(...parts.map((r) => r.z1)) + 0.5,
                };
                b.length = Math.max(b.length, b.local.x1);
            }
            b.angle = 0;
            b.flip = false;
            this.buildingViews.set(b.key, b);
        }
        // The floor a sector's team waits on: the one holding most of its rooms.
        this.wingOfSector = new Map([...sectorFloors].map(([sectorId, counts]) => [
            sectorId, [...counts].sort((x, y) => y[1] - x[1])[0][0],
        ]));

        // The automatic layout.
        const north = buildings.filter((b) => b.hasRooms);
        const south = buildings.filter((b) => !b.hasRooms);
        const cols = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, north.length) * 0.8)));
        const colWidth = Math.max(...north.map((b) => b.length), 20) + 12;
        const rows = Math.ceil(north.length / cols);
        const hubWidth = ZONES.length * ZONE_W;
        const southWidth = (this.hasHub ? hubWidth : LOT_W) + south.reduce((sum, b) => sum + b.length + 12, 0) + 8;
        const northWidth = cols * colWidth;
        const width = Math.max(northWidth, southWidth, 40);
        const minX = -width / 2;
        const gridX = minX + (width - northWidth) / 2;
        const minZ = -(rows * ROW_D) / 2 - 10;
        north.forEach((b, index) => {
            const col = index % cols;
            const row = Math.floor(index / cols);
            b.origin = new THREE.Vector3(gridX + col * colWidth + 6, 0, minZ + row * ROW_D + ROW_D / 2);
        });
        this.mainZ = minZ + rows * ROW_D + 1;
        let x = minX + 4;
        if (this.hasHub) {
            this.hubX = x;
            this.hubZ = this.mainZ + 3 + ZONE_D / 2;
            this.parkingZ = this.hubZ + ZONE_D / 2 + 7;
            x += hubWidth + 8;
        } else {
            // The car park by its entrance, on its west side.
            this.parking = { x, z: this.mainZ + 11, angle: 0 };
            x += LOT_W + 8;
        }
        for (const b of south) {
            b.origin = new THREE.Vector3(x + 6, 0, this.mainZ + 3 + b.depth / 2);
            x += b.length + 12;
        }

        // Then the plan of the edit mode. The walkway first: what is laid out automatically follows it.
        if (Number.isFinite(site.walkway)) {
            const dz = site.walkway - this.mainZ;
            this.mainZ = site.walkway;
            for (const b of buildings) {
                b.origin.z += dz;
            }
            if (this.hasHub) {
                this.hubZ += dz;
                this.parkingZ += dz;
            } else {
                this.parking.z += dz;
            }
        }
        const placeOf = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.z) ? p : null);
        const placed = buildings.filter((b) => placeOf(b.plan));
        for (const b of placed) {
            b.origin = new THREE.Vector3(b.plan.x, 0, b.plan.z);
            b.angle = b.plan.angle || 0;
            b.flip = Boolean(b.plan.flip);
        }
        const parked = !this.hasHub && placeOf(site.parking);
        if (parked) {
            const { cols, rows } = lotSize(parked);
            this.parking = { x: parked.x, z: parked.z, angle: parked.angle || 0, cols, rows };
        }
        if (this.hasHub) {
            // The common building with its car park under the reception: they stay on the walkway.
            const rx = this.hubX + ZONE_W / 2;
            this.hubRect = {
                minX: this.hubX - 0.5,
                maxX: Math.max(this.hubX + hubWidth, rx + 1 + LOT_W) + 0.5,
                minZ: this.hubZ - ZONE_D / 2 - 0.5,
                maxZ: this.parkingZ + 10,
            };
        }
        // Next to a plan, a building it does not know yet lines up along the walkway, east of everything.
        if (placed.length) {
            const taken = [...placed.map((b) => this._rectOf(b)), parked && this._parkingRect(), this.hubRect];
            let east = Math.max(...taken.filter(Boolean).map((r) => r.maxX)) + 12;
            for (const b of buildings.filter((item) => !placeOf(item.plan))) {
                b.angle = 0;
                b.origin = new THREE.Vector3(
                    east + 2.6, 0, b.hasRooms ? this.mainZ - 1 - ROW_D / 2 : this.mainZ + 3 + b.depth / 2
                );
                east += b.length + 2.6 + 12;
            }
            if (!this.hasHub && !parked) {
                this.parking = { x: east + 1, z: this.mainZ + 11, angle: 0 };
            }
        }
        const rects = [...buildings.map((b) => this._rectOf(b)), this.parking && this._parkingRect(), this.hubRect]
            .filter(Boolean);
        this.site = {
            minX: Math.min(...rects.map((r) => r.minX)) - 8,
            maxX: Math.max(...rects.map((r) => r.maxX)) + 8,
            minZ: Math.min(this.mainZ, ...rects.map((r) => r.minZ)) - 6,
            maxZ: Math.max(this.mainZ, ...rects.map((r) => r.maxZ)) + 6,
        };
    }

    /** The ground a building takes, its door included. */
    _rectOf(b) {
        return this._bRect(b, b.local.x0, b.local.x1, b.local.z0, b.local.z1);
    }

    /** A rectangle of a building's frame on the ground of the world: turned, and mirrored with it. */
    _bRect(b, x0, x1, z0, z1) {
        return b.flip ? rectOf(b.origin, b.angle, x0, x1, -z1, -z0) : rectOf(b.origin, b.angle, x0, x1, z0, z1);
    }

    /**
     * The free plan of a floor as the scene draws it, or null: the spaces of
     * the plan whose room or area is still on this floor, then the rooms and
     * areas new to it, east of the rest, a door on their west side.
     */
    _freeFloor(b, f) {
        if (!f.id || !f.plan?.free) {
            return null;
        }
        const rooms = new Map(f.rooms.map((r) => [r.id, r]));
        const areas = new Map(f.areas.map((a) => [a.id, a]));
        const spaces = [];
        for (const s of f.plan.spaces || []) {
            const pool = s.type === "room" ? rooms : s.type === "area" ? areas : null;
            if (pool && !pool.delete(s.id)) {
                continue; // moved to another floor, or gone
            }
            spaces.push({
                type: s.type, id: s.id, x: s.x, z: s.z, w: s.w, d: s.d,
                doors: (s.doors || []).map((door) => ({ side: door.side, at: door.at || 0 })),
            });
        }
        let east = spaces.length ? boundsOf(spaces).x1 : BHUB;
        for (const room of rooms.values()) {
            spaces.push({ type: "room", id: room.id, x: east + ROOM_W / 2, z: 0, w: ROOM_W, d: ROOM_D, doors: [{ side: "w", at: 0 }] });
            east += ROOM_W;
        }
        for (const area of areas.values()) {
            const w = area.surface ? Math.round(Math.min(AREA_MAX, Math.max(AREA_MIN, area.surface / AREA_D)) * 2) / 2 : ZONE_W;
            spaces.push({ type: "area", id: area.id, x: east + w / 2, z: 0, w, d: AREA_D, doors: [{ side: "w", at: 0 }] });
            east += w;
        }
        return { spaces, bounds: boundsOf(spaces), grid: new FloorGrid(spaces) };
    }

    /** Which door of a drawn ground floor is the way in: the reception's first, then a corridor's. */
    _exitRank(f, s) {
        if (s.type === "area") {
            return f.areas.find((a) => a.id === s.id)?.kind === "reception" ? 0 : 2;
        }
        return s.type === "corridor" ? 1 : 3;
    }

    /** The name of a space of a drawn floor, as a message says it. */
    _spaceName(f, s) {
        if (s.type === "room") {
            return f.rooms.find((r) => r.id === s.id)?.name || "";
        }
        if (s.type === "area") {
            return f.areas.find((a) => a.id === s.id)?.name || "";
        }
        return this.labels.corridor || "—";
    }

    /**
     * A floor laid out along its corridor, turned into a free plan that
     * draws the same: the landing of the lift, the corridor, each room, each
     * common area, and their doors.
     */
    freePlanOf(floorId) {
        const f = this.floorById.get(floorId);
        if (!f) {
            return null;
        }
        if (f.free) {
            return { free: true, spaces: f.free.spaces.map((s) => this._spaceCopy(s)) };
        }
        const depth = f.building.depth;
        const roomsEnd = BHUB + f.slots * ROOM_W;
        const spaces = [{
            type: "corridor", x: (BHUB - 0.5) / 2, z: 0, w: BHUB + 0.5, d: depth,
            doors: f.level === 0 ? [{ side: "w", at: 0 }] : [],
        }];
        if (f.slots) {
            spaces.push({ type: "corridor", x: (BHUB + roomsEnd) / 2, z: 0, w: roomsEnd - BHUB, d: CORRIDOR, doors: [] });
        }
        for (const room of f.rooms) {
            const { side, slot } = room._cell;
            spaces.push({
                type: "room", id: room.id, x: BHUB + slot * ROOM_W + ROOM_W / 2, z: side * (CORRIDOR / 2 + ROOM_D / 2),
                w: ROOM_W, d: ROOM_D, doors: [{ side: side < 0 ? "s" : "n", at: 0 }],
            });
        }
        let x = roomsEnd;
        for (const cell of f.cells) {
            spaces.push({ type: "area", id: cell.area.id, x: x + cell.width / 2, z: 0, w: cell.width, d: depth, doors: [{ side: "w", at: 0 }] });
            x += cell.width;
        }
        return { free: true, spaces };
    }

    _spaceCopy(s) {
        const copy = { type: s.type, x: s.x, z: s.z, w: s.w, d: s.d, doors: s.doors.map((door) => ({ ...door })) };
        if (s.type !== "corridor") {
            copy.id = s.id;
        }
        return copy;
    }

    /** What the edit bar calls a selected space: its room, its area, or « Corridor ». */
    spaceLabel(key) {
        const found = this._spaceOf(key);
        return found ? this._spaceName(found.f, found.s) : "";
    }

    buildingOfSpace(key) {
        return this._spaceOf(key)?.f.building.key || null;
    }

    /** The floor an edit selection stands on at the level cut: `{id, free}`, or null. */
    editFloor(key, level) {
        if (key?.startsWith("space-")) {
            const f = this.floorById.get(Number(key.split("-")[1]));
            return f ? { id: f.id, free: true } : null;
        }
        const b = this.buildingViews.get(key);
        const f = b && level !== null && b.floors.find((x) => x.level === level);
        return f?.id ? { id: f.id, free: Boolean(f.free) } : null;
    }

    /** Where a new space of w by d fits on a drawn floor: beside `near`, else east of everything. */
    freeSpaceSpot(floorId, w, d, near = null) {
        const f = this.floorById.get(floorId);
        if (!f?.free) {
            return null;
        }
        const spaces = f.free.spaces;
        const tries = [];
        if (near) {
            const e = edgesOf(near);
            tries.push(
                { x: e.x1 + w / 2, z: near.z }, { x: near.x, z: e.z1 + d / 2 },
                { x: e.x0 - w / 2, z: near.z }, { x: near.x, z: e.z0 - d / 2 },
            );
        }
        const b = f.free.bounds;
        tries.push({ x: b.x1 + w / 2, z: (b.z0 + b.z1) / 2 }, { x: (b.x0 + b.x1) / 2, z: b.z1 + d / 2 });
        for (const t of tries) {
            const space = { type: "corridor", x: snap(t.x), z: snap(t.z), w, d, doors: [] };
            if (!spaces.some((s) => overlaps(s, space))) {
                return space;
            }
        }
        return { type: "corridor", x: snap(b.x1 + w / 2 + 1), z: 0, w, d, doors: [] };
    }

    /** The ground the car park takes, from its entrance. */
    _parkingRect() {
        const p = this.parking;
        const { w, d } = lotSize(p);
        return rectOf(p, p.angle, -1, 1 + w, -d / 2, d / 2);
    }

    /** The asphalt of the car park alone, without its entrance. */
    _lotRect(p) {
        const { w, d } = lotSize(p);
        return rectOf(p, p.angle, 1, 1 + w, -d / 2, d / 2);
    }

    /**
     * The cells of a floor's rooms, on both sides of the corridor: the one of
     * the plan when nobody else holds it, else the first free one, north side
     * first. `f.slots`: the cells along each side.
     */
    _assignCells(f) {
        const taken = new Set();
        const free = [];
        let slots = Math.ceil(f.rooms.length / 2);
        for (const room of f.rooms) {
            const p = room.plan;
            const key = p && `${p.side}:${p.slot}`;
            if (p && (p.side === -1 || p.side === 1) && Number.isInteger(p.slot) && p.slot >= 0 && !taken.has(key)) {
                taken.add(key);
                room._cell = { side: p.side, slot: p.slot };
                slots = Math.max(slots, p.slot + 1);
            } else {
                free.push(room);
            }
        }
        const cells = [];
        for (const side of [-1, 1]) {
            for (let slot = 0; slot < slots; slot++) {
                if (!taken.has(`${side}:${slot}`)) {
                    cells.push({ side, slot });
                }
            }
        }
        while (cells.length < free.length) {
            cells.push({ side: -1, slot: slots }, { side: 1, slot: slots });
            slots++;
        }
        free.forEach((room, i) => {
            room._cell = cells[i];
        });
        f.slots = slots;
    }

    _buildGround() {
        const s = this.site;
        // A group of its own: the view of a basement takes the ground away.
        this.groundGroup = new THREE.Group();
        this.root.add(this.groundGroup);
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), this.materials.ground);
        ground.rotation.x = -Math.PI / 2;
        ground.position.y = -0.02;
        ground.receiveShadow = true;
        this.groundGroup.add(ground);
        const lawn = new THREE.Mesh(new THREE.PlaneGeometry(s.maxX - s.minX + 30, s.maxZ - s.minZ + 30), this.materials.lawn);
        lawn.rotation.x = -Math.PI / 2;
        lawn.position.set((s.minX + s.maxX) / 2, -0.01, (s.minZ + s.maxZ) / 2);
        lawn.receiveShadow = true;
        this.groundGroup.add(lawn);
        // The main walkway, between the wings and the common building.
        this.walkwayStrip = this._path(s.minX + 2, this.mainZ, s.maxX - 2, this.mainZ, 2.2);
        this.walkwayStrip.userData.editKey = "walkway";
    }

    _path(x1, z1, x2, z2, width = 1.6) {
        const length = Math.hypot(x2 - x1, z2 - z1);
        if (length < 0.01) {
            return;
        }
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(length + width, width), this.materials.path);
        strip.rotation.x = -Math.PI / 2;
        strip.rotation.z = -Math.atan2(z2 - z1, x2 - x1);
        strip.position.set((x1 + x2) / 2, 0.005, (z1 + z2) / 2);
        strip.receiveShadow = true;
        this.paths.add(strip);
        return strip;
    }

    /** A path through `points`, kept free of trees. */
    _lane(points, width = 1.6) {
        for (let i = 1; i < points.length; i++) {
            const [p, q] = [points[i - 1], points[i]];
            this._path(p.x, p.z, q.x, q.z, width);
            this.spurs.push([p, q]);
        }
    }

    /**
     * From a door to the main walkway: straight when nothing stands in the
     * way, else around each building or car park in the way (its own one
     * included, when its door turns its back to the walkway) by the nearer
     * side. The points after the door; the last one is on the walkway.
     */
    _spur(from) {
        const z = this.mainZ;
        const dir = z >= from.z ? 1 : -1;
        const m = 0.8;      // half a path
        const off = 1.25;   // a detour runs this far from a wall: two things stand 2.5 m apart at least
        const points = [];
        let x = from.x;
        let at = from.z;
        for (let guard = 0; guard < 8; guard++) {
            const [lo, hi] = [Math.min(at, z), Math.max(at, z)];
            const hits = (this.obstacles || []).filter((r) => x > r.minX - m && x < r.maxX + m
                && r.maxZ + m > lo && r.minZ - m < hi);
            if (!hits.length) {
                break;
            }
            const r = hits.sort((p, q) => (dir > 0 ? p.minZ - q.minZ : q.maxZ - p.maxZ))[0];
            let stop = dir > 0 ? r.minZ - off : r.maxZ + off;
            if ((stop - at) * dir < 0) {
                stop = at; // already that close: turn here
            }
            const west = r.minX - off;
            const east = r.maxX + off;
            const side = Math.abs(x - west) <= Math.abs(x - east) ? west : east;
            if (stop !== at) {
                points.push(new THREE.Vector3(x, 0, stop));
            }
            points.push(new THREE.Vector3(side, 0, stop));
            [x, at] = [side, stop];
        }
        points.push(new THREE.Vector3(x, 0, z));
        return points;
    }

    _buildWing(wing) {
        const m = this.materials;
        const group = new THREE.Group();
        group.position.copy(wing.origin);
        this.root.add(group);
        const batch = new Batch();
        const length = wing.length;
        const depth = ROOM_D * 2 + CORRIDOR;
        batch.box(m.slab, length + 1, SLAB, depth + 1, length / 2 - 0.5, SLAB / 2, 0, false);
        const line = new THREE.Mesh(new THREE.PlaneGeometry(length - HUB, 0.1), m.line);
        line.rotation.x = -Math.PI / 2;
        line.position.set(HUB + (length - HUB) / 2, SLAB + 0.02, 0);
        group.add(line);
        // The nurse station, on one side of the hub so the way in stays free.
        batch.box(m.desk, 2.6, 1, 1.2, 2.2, SLAB + 0.5, -2.6);
        batch.box(m.deskTop, 2.9, 0.08, 1.5, 2.2, SLAB + 1.04, -2.6);
        const name = wing.sector ? wing.sector.name : this.labels.looseWing || "—";
        const label = labelSprite(name.toUpperCase(), 1.4, { font: LABEL_FONT });
        label.position.set(2.2, 4.2, -2.6);
        group.add(label);
        this._billboard(label, 11, 26);

        const o = wing.origin;
        wing.station = new THREE.Vector3(o.x + 2.2, SLAB, o.z - 1.3);
        wing.hubCorridor = new THREE.Vector3(o.x + 2.2, SLAB, o.z);
        wing.edge = new THREE.Vector3(o.x - 0.9, SLAB, o.z);
        wing.exit = new THREE.Vector3(o.x - 2.6, 0, o.z);
        wing.walk = new THREE.Vector3(o.x - 2.6, 0, this.mainZ);
        wing.chain = [wing.hubCorridor, wing.edge, wing.exit, wing.walk];
        this._lane([wing.exit, wing.walk]);
        this._path(wing.exit.x, wing.exit.z, o.x - 0.5, o.z, 1.4);

        const half = Math.ceil(wing.rooms.length / 2);
        wing.rooms.forEach((room, i) => {
            const side = i < half ? -1 : 1;
            const slot = i < half ? i : i - half;
            const cx = HUB + slot * ROOM_W + ROOM_W / 2;
            const cz = side * (CORRIDOR / 2 + ROOM_D / 2);
            this._buildRoom(group, batch, wing, room, cx, cz, side);
        });
        batch.flush(group);
        wing.box = new THREE.Box3(
            new THREE.Vector3(o.x - 3, 0, o.z - depth / 2 - 1),
            new THREE.Vector3(o.x + length + 1, 3, o.z + depth / 2 + 1)
        );
    }

    _buildRoom(group, batch, wing, room, cx, cz, side, size = null) {
        const m = this.materials;
        // A room of a drawn floor has its own size, and the floor draws its walls.
        const ROOM_W = size ? size.w : ROOM_W_DEFAULT;
        const ROOM_D = size ? size.d : ROOM_D_DEFAULT;
        const g = new THREE.Group();
        g.position.set(cx, SLAB, cz);
        group.add(g);

        const floorMat = new THREE.MeshStandardMaterial({ color: "#f7f9fd", roughness: 0.9 });
        const floor = new THREE.Mesh(new THREE.BoxGeometry(ROOM_W - WALL_T, 0.04, ROOM_D - WALL_T), floorMat);
        floor.position.y = 0.02;
        floor.receiveShadow = true;
        floor.userData.pick = { kind: "room", id: room.id };
        g.add(floor);
        this.pickables.push(floor);

        // Walls, in the wing's frame for the batch.
        const back = side * (ROOM_D / 2);
        const front = -side * (ROOM_D / 2);
        if (!size) {
            batch.wall(m, ROOM_W, WALL_T, cx, cz + back);
            batch.wall(m, WALL_T, ROOM_D, cx - ROOM_W / 2, cz);
            batch.wall(m, WALL_T, ROOM_D, cx + ROOM_W / 2, cz);
            const door = 1.3;
            const seg = (ROOM_W - door) / 2;
            batch.wall(m, seg, WALL_T, cx - ROOM_W / 2 + seg / 2, cz + front);
            batch.wall(m, seg, WALL_T, cx + ROOM_W / 2 - seg / 2, cz + front);
        }

        const residents = this.residentsByRoom.get(room.id) || [];
        const beds = Math.min(Math.max(room.capacity, residents.length, 1), 3);
        const bedViews = [];
        for (let b = 0; b < beds; b++) {
            const bx = beds === 1 ? 0 : -ROOM_W / 2 + (ROOM_W / beds) * (b + 0.5);
            const bz = back - side * 1.25;
            batch.box(m.bedFrame, 1.0, 0.35, 2.1, cx + bx, SLAB + 0.25, cz + bz);
            batch.box(m.pillow, 0.75, 0.12, 0.42, cx + bx, SLAB + 0.5, cz + bz + side * 0.78);
            const blanketMat = new THREE.MeshStandardMaterial({ color: STATUS_COLORS.none, roughness: 0.7 });
            const blanket = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.14, 1.45), blanketMat);
            blanket.position.set(bx, 0.5, bz - side * 0.3);
            blanket.castShadow = true;
            blanket.receiveShadow = true;
            blanket.userData.pick = { kind: "room", id: room.id };
            g.add(blanket);
            this.pickables.push(blanket);
            const resident = residents[b];
            if (resident && !resident.away) {
                batch.add(m.skin, new THREE.SphereGeometry(0.2, 14, 10).translate(cx + bx, SLAB + 0.68, cz + bz + side * 0.72));
            }
            const pin = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), new THREE.MeshBasicMaterial({ color: STATUS_COLORS.late }));
            pin.position.set(bx, 2.1, bz);
            pin.visible = false;
            const pill = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.24, 4, 10), new THREE.MeshBasicMaterial({ color: STATUS_COLORS.due }));
            pill.rotation.z = Math.PI / 2;
            pill.position.set(bx + 0.42, 1.75, bz);
            pill.visible = false;
            const fall = labelSprite("!", 0.62, { bg: "#f59e0b", fg: "#ffffff", border: null, pad: 26, radius: 40 });
            fall.position.set(bx - 0.45, 1.85, bz);
            fall.visible = false;
            this._billboard(fall, 9, 22);
            g.add(pin, pill, fall);
            // Two beds: stand between them; three: at the foot of the bed.
            const bedside = beds === 3
                ? new THREE.Vector3(bx, 0, bz - side * 1.45)
                : new THREE.Vector3(bx + (beds === 2 && b === 1 ? -0.85 : 0.85), 0, bz);
            bedViews.push({ resident, blanketMat, pin, pill, fall, bedside, bedCenter: new THREE.Vector3(bx, 0, bz) });
        }

        const number = floorText(room.name, 0.9);
        number.position.set(0, 0.05, front - side * 0.9);
        g.add(number);

        g.updateWorldMatrix(true, false); // its holder too, on a drawn floor
        const world = (v) => g.localToWorld(v.clone());
        this.roomViews.set(room.id, {
            room, group: g, floorMat, beds: bedViews, wingKey: wing.key, order: room._order,
            door: world(new THREE.Vector3(0, 0, front)),
            corridor: world(new THREE.Vector3(0, 0, front - side * (CORRIDOR / 2))),
            cartSpot: world(new THREE.Vector3(0.9, 0, front - side * 0.7)),
            center: world(new THREE.Vector3(0, 0, -side * 0.2)),
            bedside: bedViews.map((b) => world(b.bedside)),
            bedCenter: bedViews.map((b) => world(b.bedCenter)),
        });
    }

    /**
     * One building, floor by floor. Each floor is a group of its own, so the
     * level cut hides it whole; the columns under a slab belong to the floor
     * they carry. The way out of every floor goes down the lift to the
     * ground floor hub, out of the west door and along a path to the walkway.
     */
    _buildBuilding(b) {
        const o = b.origin;
        const group = new THREE.Group();
        group.position.set(o.x, 0, o.z);
        group.rotation.y = THREE.MathUtils.degToRad(b.angle);
        // Mirrored: the north side of the corridor goes south, the lift and the door stay.
        group.scale.z = b.flip ? -1 : 1;
        group.userData.editKey = b.key;
        this.root.add(group);
        b.group = group;
        // A point of the building, in the world: its frame turns (and flips) with it.
        const flip = b.flip ? -1 : 1;
        const at = (x, y, z) => toWorld(o, b.angle, x, y, z * flip);
        b.at = at;
        const way = b.exitLocal;   // a drawn ground floor: its door to the outside
        b.edge = way ? at(way.edge.x, SLAB, way.edge.z) : at(-0.9, SLAB, 0);
        b.exit = way ? at(way.exit.x, 0, way.exit.z) : at(-2.6, 0, 0);
        const spur = this._spur(b.exit);
        b.walk = spur[spur.length - 1];
        this._lane([b.exit, ...spur]);
        const door = way ? at(way.door.x, 0, way.door.z) : at(-0.5, 0, 0);
        this._path(b.exit.x, b.exit.z, door.x, door.z, 1.4);
        // A single level drawn freely has no lift: its hub is the way in.
        b.lift = !(b.floors.length === 1 && b.floors[0].free);
        const byLevel = new Map(b.floors.map((f) => [f.level, f]));
        for (const f of b.floors) {
            const y = f.level * STOREY + SLAB;
            f.y0 = f.level * STOREY;
            f.hub = b.lift ? at(2.2, y, 0) : b.edge;
            f.liftDoor = at(LIFT_X, y, 1.2);
            f.liftIn = at(LIFT_X, y, LIFT_Z);
        }
        const ground = byLevel.get(0);
        // On a drawn ground floor, the way from the lift to the door is found on its grid.
        const across = ground.free && ground.hub !== b.edge
            ? ground.free.grid.way({ x: 2.2, z: 0 }, way ? way.edge : { x: -0.9, z: 0 }) || []
            : [];
        b.groundWay = across.map((p) => at(p.x, SLAB, p.z));
        for (const f of b.floors) {
            const chain = [f.hub];
            if (f !== ground) {
                chain.push(f.liftDoor, f.liftIn);
                const step = f.level > 0 ? -1 : 1;
                for (let level = f.level + step; level !== 0; level += step) {
                    if (byLevel.has(level)) {
                        chain.push(byLevel.get(level).liftIn);
                    }
                }
                chain.push(ground.liftIn, ground.liftDoor, ground.hub);
            }
            f.chain = [...chain, ...b.groundWay, ...(chain[chain.length - 1] === b.edge ? [] : [b.edge]), b.exit, ...spur];
        }
        const top = b.floors[b.floors.length - 1];
        b.floors.forEach((f, i) => (f.free ? this._buildFreeFloor : this._buildFloor).call(
            this, b, f, i ? b.floors[i - 1] : null, f === top
        ));
        const label = labelSprite(b.name.toUpperCase(), 1.5, { font: LABEL_FONT });
        label.position.set((b.local.x0 + b.local.x1) / 2, top.y0 + SLAB + 4.4, (b.local.z0 + b.local.z1) / 2);
        group.add(label);
        this._billboard(label, 12, 28);
        b.label = label;
        // From the ground up: the basements are under the lawn in every view but their own.
        b.box = boxOf(this._bRect(b, b.local.x0 - 0.4, b.local.x1 + 1, b.local.z0 - 0.5, b.local.z1 + 0.5), 0, top.y0 + 3);
        group.updateWorldMatrix(true, false); // the grids read the world through it
    }

    /**
     * A floor drawn space by space: its slab under all of them, the walls
     * once each with their doors, the rooms turned to face their door, the
     * common areas furnished, the lift when the building has levels.
     */
    _buildFreeFloor(b, f, below, isTop) {
        const m = this.materials;
        const group = new THREE.Group();
        group.position.set(0, f.y0, 0);
        b.group.add(group);
        f.group = group;
        f.topLabels = [];
        f.doors = [];
        const batch = new Batch();
        const r = f.free.bounds;
        const [cx, cz, w, d] = [(r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, r.x1 - r.x0, r.z1 - r.z0];
        batch.box(m.slab, w + 1, SLAB, d + 1, cx, SLAB / 2, cz, false);
        if (below) {
            const h = (f.level - below.level) * STOREY - SLAB;
            for (const [x, z] of [[r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1]]) {
                batch.box(m.column, 0.3, h, 0.3, x, -h / 2, z);
            }
        }
        if (b.lift) {
            const shaft = isTop ? 2.4 : STOREY - SLAB;
            batch.box(m.glass, 2, shaft, 2, LIFT_X, SLAB + shaft / 2, LIFT_Z, false);
            batch.box(m.navy, 2.1, 0.06, 2.1, LIFT_X, SLAB + shaft, LIFT_Z, false);
        }
        const name = f.name || (f.level ? "" : this.labels.groundFloor || "");
        if (name) {
            const label = labelSprite(name.toUpperCase(), 1.1, { font: LABEL_FONT });
            label.position.set(cx, SLAB + 3.1, r.z0 - 1.5);
            group.add(label);
            this._billboard(label, 10, 22);
            f.topLabels.push(label);
        }
        for (const wall of wallsOf(f.free.spaces, WALL_T)) {
            batch.wall(m, wall.w, wall.d, wall.x, wall.z);
        }
        const wing = this.wingByKey.get(f.key);
        if (wing) {
            const o = b.origin;
            const corridor = f.free.spaces.find((s) => s.type === "corridor");
            wing.origin = new THREE.Vector3(o.x, f.y0, o.z);
            wing.length = r.x1;
            wing.station = corridor ? b.at(corridor.x, f.y0 + SLAB, corridor.z) : f.hub;
            wing.hubCorridor = f.hub;
            wing.chain = f.chain;
            wing.box = boxOf(this._bRect(b, r.x0 - 0.5, r.x1 + 0.5, r.z0 - 0.5, r.z1 + 0.5), f.y0, f.y0 + 3);
        }
        for (const s of f.free.spaces) {
            if (s.type === "room") {
                const room = f.rooms.find((x) => x.id === s.id);
                if (room && wing) {
                    this._buildFreeRoom(group, wing, room, s);
                }
            } else if (s.type === "area") {
                const area = f.areas.find((x) => x.id === s.id);
                if (area) {
                    this._buildFreeArea(group, batch, b, f, s, area);
                }
            }
        }
        batch.flush(group);
        f.box = boxOf(this._bRect(b, r.x0 - 0.5, r.x1 + 0.5, r.z0 - 0.5, r.z1 + 0.5), f.y0, f.y0 + 3);
    }

    /** A room of a drawn floor: the room of a corridor, turned so that its door faces its first door. */
    _buildFreeRoom(group, wing, room, s) {
        const door = s.doors[0] || { side: "n", at: 0 };
        const turn = { n: 0, s: Math.PI, e: -Math.PI / 2, w: Math.PI / 2 }[door.side];
        const sideways = door.side === "e" || door.side === "w";
        const holder = new THREE.Group();
        holder.position.set(s.x, 0, s.z);
        holder.rotation.y = turn;
        group.add(holder);
        const batch = new Batch();
        this._buildRoom(holder, batch, wing, room, 0, 0, 1, { w: sideways ? s.d : s.w, d: sideways ? s.w : s.d });
        batch.flush(holder);
        // Its way in is its real door, wherever it stands on the wall.
        const v = this.roomViews.get(room.id);
        const p = doorPoint(s, door);
        const b = wing.building;
        const y = wing.floor.y0 + SLAB;
        v.door = b.at(p.x, y, p.z);
        v.corridor = b.at(p.x + p.nx * 1.2, y, p.z + p.nz * 1.2);
    }

    /** A common area of a drawn floor: its tinted floor, its name, its furniture, the zone people go to. */
    _buildFreeArea(group, batch, b, f, s, area) {
        const floorMat = new THREE.MeshStandardMaterial({ color: ZONE_TINTS[area.kind] || ZONE_TINTS.other, roughness: 0.9 });
        const floor = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.2, s.w - 0.2), 0.04, Math.max(0.2, s.d - 0.2)), floorMat);
        floor.position.set(s.x, SLAB + 0.02, s.z);
        floor.receiveShadow = true;
        floor.userData.pick = { kind: "area", id: area.id };
        group.add(floor);
        this.pickables.push(floor);
        const label = labelSprite((area.name || "").toUpperCase(), 1.1, { font: LABEL_FONT });
        label.position.set(s.x, SLAB + 3.1, s.z);
        group.add(label);
        this._billboard(label, 9, 20);
        f.topLabels.push(label);
        this._furnish(batch, area.kind, s.x, s.z, { width: s.w, depth: s.d, capacity: area.capacity });
        const y = f.y0 + SLAB;
        const lobby = b.at(s.x, y, s.z);
        const [px, pz] = ZONE_POINT[area.kind] || ZONE_POINT.other;
        const keep = (v, half) => Math.max(-Math.max(0, half - 0.8), Math.min(Math.max(0, half - 0.8), v));
        const key = `area-${area.id}`;
        this.zones.set(key, {
            key, kind: area.kind, areaId: area.id, floorKey: f.key, level: f.level, buildingKey: b.key,
            point: b.at(s.x + keep(px, s.w / 2), y, s.z + keep(pz, s.d / 2)),
            lobby,
            inner: [lobby],
            chain: [lobby, ...f.chain],
            box: boxOf(this._bRect(b, s.x - s.w / 2, s.x + s.w / 2, s.z - s.d / 2, s.z + s.d / 2), f.y0, f.y0 + 3),
        });
        if (!this.zoneByKind.has(area.kind)) {
            this.zoneByKind.set(area.kind, []);
        }
        this.zoneByKind.get(area.kind).push(key);
        this.areaViews.set(area.id, { area, floorMat, zoneKey: key });
    }

    _buildFloor(b, f, below, isTop) {
        const m = this.materials;
        const length = b.length;
        const depth = b.depth;
        const group = new THREE.Group();
        group.position.set(0, f.y0, 0);
        b.group.add(group);
        f.group = group;
        f.topLabels = [];
        const batch = new Batch();
        batch.box(m.slab, length + 1, SLAB, depth + 1, length / 2 - 0.5, SLAB / 2, 0, false);
        if (below) {
            const h = (f.level - below.level) * STOREY - SLAB;
            const count = Math.max(2, Math.ceil((length + 1) / 8) + 1);
            for (let k = 0; k < count; k++) {
                const x = -0.35 + ((length + 0.2) * k) / (count - 1);
                for (const z of [-depth / 2 - 0.15, depth / 2 + 0.15]) {
                    batch.box(m.column, 0.3, h, 0.3, x, -h / 2, z);
                }
            }
        }
        // The lift, a glass shaft up to the next floor.
        const shaft = isTop ? 2.4 : STOREY - SLAB;
        batch.box(m.glass, 2, shaft, 2, LIFT_X, SLAB + shaft / 2, LIFT_Z, false);
        batch.box(m.navy, 2.1, 0.06, 2.1, LIFT_X, SLAB + shaft, LIFT_Z, false);
        const name = b.id === false ? "" : f.name || (f.level ? "" : this.labels.groundFloor || "");
        if (name) {
            const label = labelSprite(name.toUpperCase(), 1.1, { font: LABEL_FONT });
            label.position.set(LIFT_X, SLAB + 3.1, -4.4);
            group.add(label);
            this._billboard(label, 10, 22);
            f.topLabels.push(label);
        }
        const roomsEnd = BHUB + f.slots * ROOM_W;
        const wing = this.wingByKey.get(f.key);
        if (wing) {
            const line = new THREE.Mesh(new THREE.PlaneGeometry(roomsEnd - BHUB, 0.1), m.line);
            line.rotation.x = -Math.PI / 2;
            line.position.set(BHUB + (roomsEnd - BHUB) / 2, SLAB + 0.02, 0);
            group.add(line);
            batch.box(m.desk, 2.6, 1, 1.2, 2.2, SLAB + 0.5, -2.6);
            batch.box(m.deskTop, 2.9, 0.08, 1.5, 2.2, SLAB + 1.04, -2.6);
            const o = b.origin;
            wing.origin = new THREE.Vector3(o.x, f.y0, o.z);
            wing.length = roomsEnd;
            wing.station = b.at(2.2, f.y0 + SLAB, -1.3);
            wing.hubCorridor = f.hub;
            wing.chain = f.chain;
            for (const room of f.rooms) {
                const { side, slot } = room._cell;
                this._buildRoom(group, batch, wing, room, BHUB + slot * ROOM_W + ROOM_W / 2, side * (CORRIDOR / 2 + ROOM_D / 2), side);
            }
            wing.box = boxOf(rectOf(o, b.angle, -1, roomsEnd + 0.5, -depth / 2 - 0.5, depth / 2 + 0.5), f.y0, f.y0 + 3);
        }
        f.doors = [];
        let x = roomsEnd;
        f.cells.forEach((cell, i) => {
            cell.x0 = x; // where the edit mode finds it along the corridor
            this._buildArea(group, batch, b, f, cell, x, i === f.cells.length - 1);
            x += cell.width;
        });
        batch.flush(group);
        f.box = boxOf(rectOf(b.origin, b.angle, -1, length + 0.5, -depth / 2 - 0.5, depth / 2 + 0.5), f.y0, f.y0 + 3);
    }

    /** A common area: a cell across the building, entered from the corridor side. */
    _buildArea(group, batch, b, f, cell, x0, last) {
        const m = this.materials;
        const area = cell.area;
        const w = cell.width;
        const depth = b.depth;
        const cx = x0 + w / 2;
        const floorMat = new THREE.MeshStandardMaterial({ color: ZONE_TINTS[area.kind] || ZONE_TINTS.other, roughness: 0.9 });
        const floor = new THREE.Mesh(new THREE.BoxGeometry(w - 0.2, 0.04, depth - 0.2), floorMat);
        floor.position.set(cx, SLAB + 0.02, 0);
        floor.receiveShadow = true;
        floor.userData.pick = { kind: "area", id: area.id };
        group.add(floor);
        this.pickables.push(floor);
        const door = 2;
        const seg = (depth - door) / 2;
        batch.wall(m, WALL_T, seg, x0, -depth / 2 + seg / 2);
        batch.wall(m, WALL_T, seg, x0, depth / 2 - seg / 2);
        batch.wall(m, w, WALL_T, cx, -depth / 2);
        batch.wall(m, w, WALL_T, cx, depth / 2);
        if (last) {
            batch.wall(m, WALL_T, depth, x0 + w, 0);
        }
        const label = labelSprite((area.name || "").toUpperCase(), 1.1, { font: LABEL_FONT });
        label.position.set(cx, SLAB + 3.1, 0);
        group.add(label);
        this._billboard(label, 9, 20);
        f.topLabels.push(label);
        this._furnish(batch, area.kind, cx, 0, { width: w, depth, capacity: area.capacity });
        f.doors.push(b.at(x0, f.y0 + SLAB, 0));
        // In through the middle of the area, then door by door back to the hub.
        const lobby = b.at(cx, f.y0 + SLAB, 0);
        const inner = [lobby, ...[...f.doors].reverse()];
        const [px, pz] = ZONE_POINT[area.kind] || ZONE_POINT.other;
        const key = `area-${area.id}`;
        this.zones.set(key, {
            key, kind: area.kind, areaId: area.id, floorKey: f.key, level: f.level, buildingKey: b.key,
            point: b.at(cx + px, f.y0 + SLAB, pz),
            lobby,
            inner,
            chain: [...inner, ...f.chain],
            box: boxOf(rectOf(b.origin, b.angle, x0, x0 + w, -depth / 2, depth / 2), f.y0, f.y0 + 3),
        });
        if (!this.zoneByKind.has(area.kind)) {
            this.zoneByKind.set(area.kind, []);
        }
        this.zoneByKind.get(area.kind).push(key);
        this.areaViews.set(area.id, { area, floorMat, zoneKey: key });
    }

    _buildHub() {
        const m = this.materials;
        const labels = this.labels.zones || {};
        const group = new THREE.Group();
        this.root.add(group);
        this.hubGroup = group;
        const batch = new Batch();
        const z0 = this.hubZ;
        const north = z0 - ZONE_D / 2;
        const south = z0 + ZONE_D / 2;
        const tints = ZONE_TINTS;
        const door = 2;
        const seg = (ZONE_W - door) / 2;
        const gap = 1.8;
        const part = (ZONE_D - gap) / 2;
        ZONES.forEach((key, i) => {
            const x0 = this.hubX + i * ZONE_W;
            const cx = x0 + ZONE_W / 2;
            batch.box(m.slab, ZONE_W, SLAB, ZONE_D, cx, SLAB / 2, z0, false);
            const floor = new THREE.Mesh(
                new THREE.BoxGeometry(ZONE_W - 0.2, 0.04, ZONE_D - 0.2),
                new THREE.MeshStandardMaterial({ color: tints[key], roughness: 0.9 })
            );
            floor.position.set(cx, SLAB + 0.02, z0);
            floor.receiveShadow = true;
            group.add(floor);
            batch.wall(m, seg, WALL_T, x0 + seg / 2, north);
            batch.wall(m, seg, WALL_T, x0 + ZONE_W - seg / 2, north);
            if (key === "reception") {
                batch.wall(m, seg, WALL_T, x0 + seg / 2, south);
                batch.wall(m, seg, WALL_T, x0 + ZONE_W - seg / 2, south);
            } else {
                batch.wall(m, ZONE_W, WALL_T, cx, south);
            }
            batch.wall(m, WALL_T, part, x0, north + part / 2);
            batch.wall(m, WALL_T, part, x0, south - part / 2);
            if (i === ZONES.length - 1) {
                batch.wall(m, WALL_T, ZONE_D, x0 + ZONE_W, z0);
            }
            const label = labelSprite((labels[key] || key).toUpperCase(), 1.2, { font: LABEL_FONT });
            label.position.set(cx, 3.6, z0);
            group.add(label);
            this._billboard(label, 10, 22);
            this._furnish(batch, key, cx, z0);
            const [px, pz] = ZONE_POINT[key];
            const zone = {
                key,
                kind: key,
                point: new THREE.Vector3(cx + px, SLAB, z0 + pz),
                lobby: new THREE.Vector3(cx, SLAB, z0),
                door: new THREE.Vector3(cx, SLAB, north),
                walk: new THREE.Vector3(cx, 0, this.mainZ),
                south: new THREE.Vector3(cx, 0, south + 1.5),
                box: new THREE.Box3(new THREE.Vector3(x0, 0, north), new THREE.Vector3(x0 + ZONE_W, 3, south)),
            };
            zone.chain = [zone.lobby, zone.door, zone.walk];
            this.zones.set(key, zone);
            this.zoneByKind.set(key, [key]);
            this._path(cx, north, cx, this.mainZ, 1.6);
        });
        batch.flush(group);
    }

    /** Furniture of a common room, on the floor of the building. */
    _furnish(batch, key, cx, cz, { width = ZONE_W, depth = ZONE_D, capacity = 0 } = {}) {
        const m = this.materials;
        const y = SLAB;
        const box = (material, w, h, d, x, z, lift = 0) => batch.box(material, w, h, d, cx + x, y + lift + h / 2, cz + z);
        const table = (x, z, r = 0.6) => {
            batch.add(m.white, new THREE.CylinderGeometry(r, r, 0.06, 20).translate(cx + x, y + 0.75, cz + z));
            batch.add(m.dark, new THREE.CylinderGeometry(0.06, 0.08, 0.72, 8).translate(cx + x, y + 0.37, cz + z));
        };
        const chair = (x, z, material = m.blue) => box(material, 0.42, 0.45, 0.42, x, z);
        const plant = (x, z) => {
            box(m.navy, 0.4, 0.4, 0.4, x, z);
            batch.add(m.plant, new THREE.IcosahedronGeometry(0.42, 0).translate(cx + x, y + 0.75, cz + z));
        };
        const cart = (kind, x, z) => {
            const c = makeCart(kind);
            c.visible = true;
            c.position.set(cx + x, y, cz + z);
            batch.bake(c);
        };
        switch (key) {
            case "reception":
                box(m.navy, 3.2, 1.05, 0.7, 2, -0.5);
                box(m.white, 3.4, 0.06, 0.9, 2, -0.5, 1.05);
                plant(-3.6, 2.8);
                plant(3.6, 2.8);
                for (const x of [-3, -2.2, 1.8, 2.6]) {
                    chair(x, 2.4, m.furniture);
                }
                break;
            case "office":
                for (const [x, z] of [[-2.6, -1.6], [2.6, -1.6], [-2.6, 1.4], [2.6, 1.4]]) {
                    box(m.wood, 1.8, 0.06, 0.9, x, z, 0.72);
                    box(m.furniture, 1.7, 0.7, 0.8, x, z);
                    chair(x, z + 0.85);
                }
                box(m.white, 2.4, 1.8, 0.5, 0, 3.45);
                break;
            case "care_room":
                for (const x of [-3.2, -2.2, -1.2]) {
                    box(m.white, 0.9, 1.9, 0.5, x, -3.4);
                    box(m.blue, 0.06, 0.4, 0.04, x + 0.3, -3.13, 0.9);
                }
                box(m.furniture, 2.6, 0.9, 1.0, 2, -1.2);
                box(m.white, 2.7, 0.06, 1.1, 2, -1.2, 0.9);
                cart("dose", -2.8, 1.4);
                break;
            case "paramedical":
                for (const x of [-3.0, -1.8]) {
                    for (const z of [-2.5, 0.5]) {
                        box(m.dark, 0.08, 0.95, 0.08, x, z);
                    }
                    batch.add(m.white, new THREE.CylinderGeometry(0.04, 0.04, 3.1, 8)
                        .rotateX(Math.PI / 2).translate(cx + x, y + 0.95, cz - 1));
                }
                box(m.blue, 2.2, 0.08, 3.4, 2.6, 1);
                box(m.furniture, 2, 0.5, 0.9, -2.6, 2.4);
                break;
            case "activity":
                box(m.blue, 2.6, 0.5, 0.9, -2.2, -2.6);
                box(m.blue, 2.6, 0.4, 0.2, -2.2, -3.0, 0.5);
                box(m.blue, 0.9, 0.5, 2.0, -3.6, -1.2);
                box(m.dark, 1.8, 1.0, 0.1, 2.4, -3.85, 0.8);
                table(2.2, 1.8, 0.8);
                for (const [x, z] of [[1.2, 1.8], [3.2, 1.8], [2.2, 0.8], [2.2, 2.8]]) {
                    chair(x, z, m.furniture);
                }
                plant(-3.7, 3.1);
                break;
            case "restaurant":
            case "cafeteria": {
                // Tables over the whole room, an aisle down the middle; as
                // many as the seats it takes, when known.
                const cafeteria = key === "cafeteria";
                if (cafeteria) {
                    box(m.wood, Math.min(4.4, width - 3), 1.05, 0.7, 0, -depth / 2 + 0.9);
                    box(m.white, Math.min(4.6, width - 2.8), 0.06, 0.9, 0, -depth / 2 + 0.9, 1.05);
                }
                const seats = cafeteria ? [[-0.7, 0], [0.7, 0]] : [[-0.85, 0], [0.85, 0], [0, -0.85], [0, 0.85]];
                const xs = [];
                for (let x = 2.4; x <= width / 2 - 1.2; x += 2.8) {
                    xs.push(-x, x);
                }
                let tables = capacity ? Math.ceil(capacity / seats.length) : Infinity;
                for (let z = -depth / 2 + (cafeteria ? 2.6 : 1.6); z <= depth / 2 - 1.2 && tables > 0; z += 2.4) {
                    for (const x of xs) {
                        if (tables-- <= 0) {
                            break;
                        }
                        table(x, z, cafeteria ? 0.45 : 0.6);
                        for (const [dx, dz] of seats) {
                            chair(x + dx, z + dz, cafeteria ? m.blue : m.wood);
                        }
                    }
                }
                break;
            }
            case "laundry": {
                const count = Math.min(8, Math.max(2, Math.floor((width - 2) / 1.1)));
                for (let i = 0; i < count; i++) {
                    const x = -((count - 1) * 1.1) / 2 + i * 1.1;
                    box(m.white, 0.9, 1.0, 0.8, x, -depth / 2 + 0.7);
                    batch.add(m.dark, new THREE.CylinderGeometry(0.25, 0.25, 0.04, 16)
                        .rotateX(Math.PI / 2).translate(cx + x, y + 0.55, cz - depth / 2 + 1.12));
                }
                box(m.furniture, 3, 0.9, 1.2, 0, 1.8);
                box(m.white, 3.1, 0.06, 1.3, 0, 1.8, 0.9);
                cart("clean", -3, 2.6);
                break;
            }
            case "hairdresser":
                for (const x of [-2.2, 0, 2.2]) {
                    box(m.white, 1.2, 1.3, 0.08, x, -depth / 2 + 0.25, 0.9);
                    box(m.furniture, 1.3, 0.8, 0.5, x, -depth / 2 + 0.5);
                    box(m.navy, 0.6, 0.55, 0.6, x, -depth / 2 + 1.6);
                }
                for (const x of [-3.2, -2.4]) {
                    chair(x, depth / 2 - 1.4, m.furniture);
                }
                plant(3.4, depth / 2 - 1.2);
                break;
            case "chapel":
                box(m.wood, 1.6, 1.0, 0.7, 0, -depth / 2 + 1.0);
                plant(-1.6, -depth / 2 + 0.9);
                plant(1.6, -depth / 2 + 0.9);
                for (let z = -depth / 2 + 2.6; z <= depth / 2 - 2.2; z += 1.3) {
                    for (const x of [-2.2, 2.2]) {
                        box(m.wood, 2.6, 0.45, 0.45, x, z);
                        box(m.wood, 2.6, 0.5, 0.08, x, z + 0.22, 0.45);
                    }
                }
                break;
            case "other":
                for (const x of [-3, -1.5]) {
                    box(m.furniture, 1.3, 1.8, 0.5, x, -depth / 2 + 0.6);
                }
                table(1.8, -0.8, 0.7);
                chair(1.0, -0.8, m.furniture);
                chair(2.6, -0.8, m.furniture);
                plant(3.4, depth / 2 - 1.2);
                break;
            case "kitchen":
                box(m.white, 2.9, 0.9, 0.8, -2.65, -3.4);
                box(m.white, 2.9, 0.9, 0.8, 2.65, -3.4);
                box(m.dark, 1.4, 0.92, 0.82, -2.6, -3.4);
                box(m.furniture, 3.4, 0.9, 1.4, 0, 1.6);
                box(m.white, 1.0, 2.0, 0.8, 3.5, 2.9);
                break;
            case "technical":
                for (const x of [-3.2, -1.6, 2.6]) {
                    box(m.furniture, 1.5, 2.0, 0.5, x, -3.4);
                }
                for (const [x, z] of [[-2.6, 0.6], [-1.9, 0.9], [-2.3, 1.6]]) {
                    box(m.wood, 0.6, 0.5, 0.6, x, z);
                }
                cart("clean", 2.4, 1.4);
                break;
        }
    }

    /** Car park, street lamps along the walkway, trees. */
    _buildOutside() {
        const m = this.materials;
        const reception = this.hasHub ? this.zones.get("reception") : null;
        // The car park, from its entrance on its west side: below the
        // reception, or where the plan (or the automatic layout) puts it when
        // the common areas are inside the buildings.
        const place = reception
            ? { x: reception.lobby.x, z: this.parkingZ + 3, angle: 0 }
            : this.parking;
        const group = new THREE.Group();
        group.position.set(place.x, 0, place.z);
        group.rotation.y = THREE.MathUtils.degToRad(place.angle);
        if (!reception) {
            group.userData.editKey = "parking";
        }
        this.outside.add(group);
        this.parkingGroup = group;
        const size = lotSize(reception ? null : place);
        const lot = new THREE.Mesh(new THREE.PlaneGeometry(size.w, size.d), m.asphalt);
        lot.rotation.x = -Math.PI / 2;
        lot.position.set(1 + size.w / 2, 0.003, 0);
        lot.receiveShadow = true;
        group.add(lot);
        const lotRect = this._lotRect({ ...place, cols: size.cols, rows: size.rows });
        this.parkingBox = boxOf(lotRect, 0, 1.5);
        this.entrance = new THREE.Vector3(place.x, 0, place.z);
        if (reception) {
            this._path(place.x, reception.south.z - 1.5, place.x, place.z, 2);
            this.entranceChain = [reception.south, reception.lobby, reception.door, reception.walk];
        } else {
            this.entranceChain = this._spur(this.entrance);
            this._lane([this.entrance, ...this.entranceChain], 2);
        }
        const lines = new Batch();
        this.cars = [];
        for (let i = 0; i < size.cols * size.rows; i++) {
            // Rows two by two around an aisle, from the north edge of the lot.
            const line = i % size.rows;
            const row = line % 2;
            const col = Math.floor(i / size.rows);
            const x = 3 + col * SPOT;
            const z = -size.d / 2 + BAY_D / 2 + Math.floor(line / 2) * BAY_D + (row ? 3.4 : -3.4);
            const car = makeCar(`car-${i}`);
            car.position.set(x, 0, z);
            car.rotation.y = row ? Math.PI : 0;
            group.add(car);
            this.cars.push(car);
            lines.box(m.white, 0.08, 0.01, 4.4, x - SPOT / 2, 0.006, z, false);
        }
        lines.flush(group);
        const batch = new Batch();

        // Street lamps along the walkway: lit at night.
        const s = this.site;
        for (let x = s.minX + 6; x < s.maxX - 4; x += 13) {
            batch.add(m.dark, new THREE.CylinderGeometry(0.06, 0.08, 3.2, 8).translate(x, 1.6, this.mainZ + 1.7));
            batch.add(m.bulb, new THREE.SphereGeometry(0.22, 12, 8).translate(x, 3.3, this.mainZ + 1.7), false);
        }

        // Trees around the site, never on a building, a path or the car park.
        const blocked = [
            ...(this.buildingsMode ? [...this.buildingViews.values()].map((b) => b.box) : this.wings.map((w) => w.box)),
            boxOf(lotRect, 0, 3, 2),
            new THREE.Box3(new THREE.Vector3(s.minX - 50, 0, this.mainZ - 2), new THREE.Vector3(s.maxX + 50, 3, this.mainZ + 2.5)),
        ];
        const lanes = this.spurs.map(([p, q]) => new THREE.Box3(
            new THREE.Vector3(Math.min(p.x, q.x) - 2.5, 0, Math.min(p.z, q.z) - 2.5),
            new THREE.Vector3(Math.max(p.x, q.x) + 2.5, 3, Math.max(p.z, q.z) + 2.5)
        ));
        if (this.hasHub) {
            blocked.push(new THREE.Box3(
                new THREE.Vector3(this.hubX - 2, 0, this.hubZ - ZONE_D / 2 - 4),
                new THREE.Vector3(this.hubX + ZONE_W * ZONES.length + 2, 3, this.hubZ + ZONE_D / 2 + 2)
            ));
        }
        let placed = 0;
        for (let i = 0; i < 320 && placed < 80; i++) {
            const h = hash(`tree-${i}`);
            const x = s.minX - 16 + ((h % 1000) / 1000) * (s.maxX - s.minX + 32);
            const z = s.minZ - 16 + (((h >> 10) % 1000) / 1000) * (s.maxZ - s.minZ + 32);
            const p = new THREE.Vector3(x, 1, z);
            if (blocked.some((b) => b.clone().expandByScalar(4.5).containsPoint(p))) { // never hiding a room
                continue;
            }
            if (lanes.some((b) => b.containsPoint(p))) {
                continue;
            }
            const tree = makeTree(`tree-${i}`);
            tree.position.set(x, 0, z);
            batch.bake(tree);
            placed++;
        }
        batch.flush(this.outside);
    }

    /** The benches, hedges, shelters... the plan puts on the site (buildings mode only). */
    _buildObjects() {
        this.objects = [];
        if (!this.buildingsMode) {
            return;
        }
        (this.data.site?.objects || []).forEach((item, index) => {
            if (!SITE_OBJECTS[item?.kind] || !Number.isFinite(item.x) || !Number.isFinite(item.z)) {
                return;
            }
            const group = this._makeObject(item.kind, index);
            group.position.set(item.x, 0, item.z);
            group.rotation.y = THREE.MathUtils.degToRad(item.angle || 0);
            group.userData.editKey = `object-${index}`;
            this.outside.add(group);
            this.objects.push({ kind: item.kind, x: item.x, z: item.z, angle: item.angle || 0, key: `object-${index}`, group });
        });
    }

    _makeObject(kind, index) {
        const m = this.materials;
        const M = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
        const mats = (this._objectMaterials ||= {
            leaf: M("#7aae7c"),
            soil: M("#8a6d55"),
            roof: M("#0b1f4d"),
            glass: new THREE.MeshStandardMaterial({ color: "#cfe0ff", transparent: true, opacity: 0.45, roughness: 0.2 }),
            flowers: ["#ff7a8a", "#ffd166", "#b28dff", "#ffffff"].map(M),
        });
        const group = new THREE.Group();
        const box = (mat, w, h, d, x, y, z) => {
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
            mesh.position.set(x, y, z);
            mesh.castShadow = true;
            group.add(mesh);
            return mesh;
        };
        if (kind === "tree") {
            const tree = makeTree(`object-tree-${index}`);
            tree.rotation.y = 0;
            group.add(tree);
        } else if (kind === "hedge") {
            box(mats.leaf, 4, 1.2, 0.9, 0, 0.6, 0);
        } else if (kind === "bench") {
            box(m.wood, 1.8, 0.08, 0.45, 0, 0.45, 0);
            box(m.wood, 1.8, 0.4, 0.06, 0, 0.75, -0.22);
            for (const x of [-0.75, 0.75]) {
                box(m.dark, 0.08, 0.45, 0.4, x, 0.22, 0);
            }
        } else if (kind === "shelter") {
            for (const [x, z] of [[-1.5, -1.1], [1.5, -1.1], [-1.5, 1.1], [1.5, 1.1]]) {
                box(m.dark, 0.1, 2.4, 0.1, x, 1.2, z);
            }
            box(mats.roof, 3.4, 0.12, 2.6, 0, 2.45, 0);
            box(mats.glass, 3, 1.8, 0.04, 0, 1.2, -1.1);
            box(m.wood, 2.6, 0.08, 0.4, 0, 0.45, -0.8);
        } else if (kind === "flowerbed") {
            const bed = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.3, 20), mats.soil);
            bed.position.y = 0.15;
            group.add(bed);
            for (let i = 0; i < 14; i++) {
                const h = hash(`bloom-${index}-${i}`);
                const flower = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), mats.flowers[h % 4]);
                const a = (i / 14) * Math.PI * 2;
                const r = 0.4 + (h % 100) / 100;
                flower.position.set(Math.cos(a) * r, 0.42, Math.sin(a) * r);
                group.add(flower);
            }
        } else if (kind === "lamp") {
            const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.2, 8), m.dark);
            post.position.y = 1.6;
            const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), m.bulb);
            bulb.position.y = 3.3;
            group.add(post, bulb);
        } else if (kind === "path") {
            const strip = new THREE.Mesh(new THREE.PlaneGeometry(6, 2), m.path);
            strip.rotation.x = -Math.PI / 2;
            strip.position.y = 0.02;
            strip.receiveShadow = true;
            group.add(strip);
        }
        return group;
    }

    /** The ground an object of the plan takes. */
    _objectRect(o) {
        const [w, d] = SITE_OBJECTS[o.kind];
        return rectOf(o, o.angle, -w / 2, w / 2, -d / 2, d / 2);
    }

    /**
     * Where a new object can stand, from (x, z) outwards in rings of 3 m:
     * clear of the buildings, the car park, the walkway and the other objects
     * (`_takenRects` lists the buildings, the car park and the common building first).
     */
    freeSpot(kind, x, z) {
        // Two metres from a building or the car park, half a metre from another object.
        const solid = [...this.buildingViews.values()].length + (this.parking ? 1 : 0) + (this.hubRect ? 1 : 0);
        const taken = this._takenRects().map((r, i) => (i < solid
            ? { minX: r.minX - 1.5, maxX: r.maxX + 1.5, minZ: r.minZ - 1.5, maxZ: r.maxZ + 1.5 } : r));
        const walkway = { minX: -Infinity, maxX: Infinity, minZ: this.mainZ - 1.1, maxZ: this.mainZ + 1.1 };
        for (let ring = 0; ring < 40; ring++) {
            const steps = Math.max(1, ring * 8);
            for (let i = 0; i < steps; i++) {
                const a = (i / steps) * Math.PI * 2;
                const spot = { kind, x: snap(x + Math.cos(a) * ring * 3), z: snap(z + Math.sin(a) * ring * 3), angle: 0 };
                const r = this._objectRect(spot);
                if (!taken.some((t) => overlap(t, r, 0.5)) && (OBJECTS_ANYWHERE.has(kind) || !overlap(r, walkway, 0.3))) {
                    return { kind, x: spot.x, z: spot.z, angle: 0 };
                }
            }
        }
        return { kind, x: snap(x), z: snap(z), angle: 0 };
    }

    _takenRects() {
        return [
            ...[...this.buildingViews.values()].map((b) => this._rectOf(b)),
            this.parking && this._parkingRect(),
            this.hubRect,
            ...(this.objects || []).map((o) => this._objectRect(o)),
        ].filter(Boolean);
    }

    // ================================================================= routing

    /** Anchors: {room, bed, kind} · {wing} · {zone} · {entrance}, plus an `offset`. */
    _anchorPoint(a) {
        let point;
        if (a.room) {
            const v = this.roomViews.get(a.room);
            point = !v ? new THREE.Vector3() : a.kind === "clean" ? v.center : v.bedside[Math.min(a.bed || 0, v.bedside.length - 1)];
        } else if (a.wing) {
            point = this.wingByKey.get(a.wing)?.station || new THREE.Vector3();
        } else if (a.zone) {
            point = this.zones.get(a.zone)?.point || new THREE.Vector3();
        } else {
            point = this.entrance;
        }
        return a.offset ? point.clone().add(a.offset) : point;
    }

    /** The floor (or wing) an anchor stands on, when it is inside a building. */
    _floorKey(a) {
        if (a.room) {
            return this.roomViews.get(a.room)?.wingKey || null;
        }
        if (a.wing) {
            return a.wing;
        }
        return (a.zone && this.zones.get(a.zone)?.floorKey) || null;
    }

    /** Points from an anchor to the corridor of its own floor. */
    _inner(a) {
        const start = this._anchorPoint(a);
        if (a.room) {
            const v = this.roomViews.get(a.room);
            return v ? [start, v.door, v.corridor] : [start];
        }
        if (a.wing) {
            const w = this.wingByKey.get(a.wing);
            return w ? [start, w.hubCorridor] : [start];
        }
        const z = this.zones.get(a.zone);
        return z ? [start, ...(z.inner || [z.lobby])] : [start];
    }

    /** Points from an anchor out to the main walkway: along the corridor, down the lift, out of the door. */
    _chainUp(a) {
        const free = this._freeOf(a);
        if (free) {
            const start = this._anchorPoint(a);
            return [start, ...this._way(free, start, free.hub), ...free.chain];
        }
        if (a.room) {
            const v = this.roomViews.get(a.room);
            const w = v && this.wingByKey.get(v.wingKey);
            return w ? [this._anchorPoint(a), v.door, v.corridor, ...w.chain] : [this._anchorPoint(a)];
        }
        if (a.wing) {
            const w = this.wingByKey.get(a.wing);
            return w ? [this._anchorPoint(a), ...w.chain] : [this._anchorPoint(a)];
        }
        if (a.zone) {
            const z = this.zones.get(a.zone);
            return z ? [this._anchorPoint(a), ...z.chain] : [this._anchorPoint(a)];
        }
        return [this.entrance, ...this.entranceChain];
    }

    /** The drawn floor an anchor stands on, or null. */
    _freeOf(a) {
        const key = this._floorKey(a);
        const f = key && this.floorByKey.get(key);
        return f?.free ? f : null;
    }

    /** The turning points between two points of a drawn floor, found on its grid (straight when none). */
    _way(f, p, q) {
        const b = f.building;
        const from = b.group.worldToLocal(p.clone());
        const to = b.group.worldToLocal(q.clone());
        const y = f.y0 + SLAB;
        return (f.free.grid.way({ x: from.x, z: from.z }, { x: to.x, z: to.z }) || []).map((t) => b.at(t.x, y, t.z));
    }

    /** Two ways out, joined where they first meet (the same hub, lift or door), else end to end. */
    _join(up, down) {
        for (let i = 0; i < up.length; i++) {
            const j = down.indexOf(up[i]);
            if (j >= 0) {
                return [...up.slice(0, i + 1), ...down.slice(0, j).reverse()];
            }
        }
        return [...up, ...down.reverse()];
    }

    _route(a, b) {
        if ((a.room && a.room === b.room) || (a.zone && a.zone === b.zone)) {
            return [this._anchorPoint(a), this._anchorPoint(b)];
        }
        const free = this._freeOf(a);
        if (free && free === this._freeOf(b)) {
            const start = this._anchorPoint(a);
            const end = this._anchorPoint(b);
            return [start, ...this._way(free, start, end), end];
        }
        const floor = this._floorKey(a);
        if (floor && floor === this._floorKey(b)) {
            return this._join(this._inner(a), this._inner(b));
        }
        return this._join(this._chainUp(a), this._chainUp(b));
    }

    _pathLength(points) {
        let total = 0;
        for (let i = 1; i < points.length; i++) {
            total += points[i].distanceTo(points[i - 1]);
        }
        return total;
    }

    _along(points, ratio) {
        let d = Math.min(1, Math.max(0, ratio)) * this._pathLength(points);
        for (let i = 1; i < points.length; i++) {
            const l = points[i].distanceTo(points[i - 1]);
            if (d <= l || i === points.length - 1) {
                const k = l ? Math.min(1, d / l) : 1;
                return { pos: points[i - 1].clone().lerp(points[i], k), dir: points[i].clone().sub(points[i - 1]) };
            }
            d -= l;
        }
        return { pos: points[points.length - 1].clone(), dir: null };
    }

    // ================================================================== people

    _homeOf(person, index) {
        const home = FAMILY_HOME[person.family] || "activity";
        if (home !== "wing") {
            const zone = this._zoneFor(home, index);
            return zone ? { zone } : { entrance: true };
        }
        const wing = (person.sectorId && this._sectorWing(person.sectorId))
            || (person.homeWing && this.wingByKey.has(person.homeWing) ? person.homeWing : null);
        if (wing) {
            return { wing };
        }
        if (this.wings.length) {
            return { wing: this.wings[index % this.wings.length].key };
        }
        const zone = this._zoneFor("care_room", index);
        return zone ? { zone } : { entrance: true };
    }

    /** The common area a family waits in: its own kind first, then the next best, else the one nearest the ground. */
    _zoneFor(kind, seed = 0) {
        for (const k of ZONE_FALLBACK[kind] || [kind]) {
            const keys = this.zoneByKind.get(k);
            if (keys?.length) {
                return keys[seed % keys.length];
            }
        }
        let best = null;
        for (const z of this.zones.values()) {
            if (!best || Math.abs(z.level || 0) < Math.abs(best.level || 0)) {
                best = z;
            }
        }
        return best ? best.key : null;
    }

    /** The wing of a sector's team: its own wing, or by building the floor holding most of its rooms. */
    _sectorWing(sectorId) {
        const key = this.buildingsMode ? this.wingOfSector?.get(sectorId) : `sector-${sectorId}`;
        return key && this.wingByKey.has(key) ? key : null;
    }

    _visitAnchor(visit) {
        if (visit.kind === "clean") {
            return { room: visit.roomId, kind: "clean" };
        }
        const v = this.roomViews.get(visit.roomId);
        const bed = v ? Math.max(0, v.beds.findIndex((b) => b.resident && b.resident.id === visit.item.resident_id)) : 0;
        return { room: visit.roomId, bed, kind: visit.kind };
    }

    /** The day of one person as stays and walks, in time order. */
    _itinerary(person, home) {
        const legs = [];
        const walk = (points, t0, kind = null, to = null) => {
            const t1 = t0 + Math.max(this._pathLength(points) / WALK_METRES_PER_HOUR, MIN_WALK);
            legs.push({ type: "walk", t0, t1, points, kind, to });
            return t1;
        };
        const duration = (points) => Math.max(this._pathLength(points) / WALK_METRES_PER_HOUR, MIN_WALK);
        const stay = (anchor, t0, t1, extra = {}) => {
            if (t1 > t0) {
                legs.push({ type: "stay", t0, t1, anchor, point: this._anchorPoint(anchor), ...extra });
            }
        };
        const visits = person.visits;
        let start = person.start;
        let end = person.end;
        if (visits.length) {
            start = Math.min(start, visits[0].start - 0.1);
            end = Math.max(end, visits[visits.length - 1].end + 0.05);
        }
        if (person.open) {
            stay(home, start, end);
            return legs;
        }
        const entrance = { entrance: true };
        const arrive = this._route(entrance, home);
        walk(arrive, start - duration(arrive));
        let here = home;
        let free = start;
        let cartAt = null;
        visits.forEach((visit, i) => {
            const target = this._visitAnchor(visit);
            const cart = visit.kind === "care" ? null : visit.kind;
            const out = this._route(here, target);
            const gap = visit.start - duration(out) - free;
            if (gap > GO_BACK_AFTER && here !== home) {
                const prev = visits[i - 1];
                const back = walk(this._route(here, home), free, prev && prev.kind !== "care" ? prev.kind : null);
                const fromHome = this._route(home, target);
                const leave = Math.max(back, visit.start - duration(fromHome));
                stay(home, back, leave);
                walk(fromHome, leave, cart, visit);
            } else if (gap >= 0) {
                stay(here, free, visit.start - duration(out), cartAt ? { cartAt } : {});
                walk(out, visit.start - duration(out), cart, visit);
            } else {
                walk(out, free, cart, visit);
            }
            const arrived = legs[legs.length - 1].t1;
            const s0 = Math.max(visit.start, arrived);
            const s1 = Math.max(visit.end, s0 + 1 / 120);
            stay(target, s0, s1, { visit });
            here = target;
            free = s1;
            cartAt = cart ? { kind: cart, roomId: visit.roomId } : null;
        });
        if (here !== home) {
            const prev = visits[visits.length - 1];
            free = walk(this._route(here, home), free, prev && prev.kind !== "care" ? prev.kind : null);
        }
        stay(home, free, end);
        walk(this._route(home, entrance), Math.max(end, free));
        return legs;
    }

    _buildPeople() {
        this.plan.people.forEach((person, index) => {
            const color = FAMILY_COLORS[person.family] || FAMILY_COLORS.other;
            const fig = makeFigure(color, {
                seed: person.name || person.id, ghost: person.open, tag: person.open ? "?" : initials(person.name),
            });
            fig.group.visible = false;
            if (fig.label) {
                this._billboard(fig.label, 9, 24);
            }
            for (const mesh of fig.pickables) {
                mesh.userData.pick = { kind: "person", id: person.id };
                this.pickables.push(mesh);
            }
            this.root.add(fig.group);
            const h = hash(person.id);
            const home = this._homeOf(person, index);
            const spread = home.wing ? 1 : 0.5;
            home.offset = new THREE.Vector3(((h % 100) / 100 - 0.5) * 1.2 * spread, 0, (((h >> 7) % 100) / 100 - 0.5) * 0.8 * spread);
            const kinds = new Set(person.visits.map((v) => v.kind));
            const carts = {};
            for (const kind of ["dose", "clean"]) {
                if (kinds.has(kind)) {
                    carts[kind] = makeCart(kind);
                    this.root.add(carts[kind]);
                }
            }
            const ring = new THREE.Mesh(
                new THREE.RingGeometry(0.45, 0.6, 32),
                new THREE.MeshBasicMaterial({ color: "#0f43ff", transparent: true, opacity: 0.9 })
            );
            ring.rotation.x = -Math.PI / 2;
            ring.visible = false;
            this.root.add(ring);
            this.figures.set(person.id, {
                person, fig, home, carts, ring, legs: this._itinerary(person, home), wander: (h % 628) / 100,
            });
        });
    }

    /** Where a person is at `t`, and what they are doing. */
    _personAt(entry, t) {
        const legs = entry.legs;
        if (!legs.length || t < legs[0].t0 || t > legs[legs.length - 1].t1) {
            return null;
        }
        let leg = null;
        for (const l of legs) {
            if (t >= l.t0 && t <= l.t1) {
                leg = l;
                break;
            }
        }
        if (!leg) {
            // Between two legs (rounding): where the previous one ended.
            let before = legs[0];
            for (const l of legs) {
                if (l.t1 <= t) {
                    before = l;
                }
            }
            const point = before.type === "walk" ? before.points[before.points.length - 1] : before.point;
            return { pos: point.clone(), dir: null, walking: false, visit: null, cartAt: null };
        }
        if (leg.type === "walk") {
            const { pos, dir } = this._along(leg.points, (t - leg.t0) / Math.max(leg.t1 - leg.t0, 1e-6));
            // Up or down the lift: carried, not walking.
            const lift = Boolean(dir) && Math.abs(dir.y) > Math.hypot(dir.x, dir.z);
            return { pos, dir, walking: true, lift, cart: leg.kind, to: leg.to };
        }
        const pos = leg.point.clone();
        let dir = null;
        if (leg.visit && leg.visit.kind !== "clean") {
            const v = this.roomViews.get(leg.visit.roomId);
            if (v) {
                dir = v.bedCenter[Math.min(leg.anchor.bed || 0, v.bedCenter.length - 1)].clone().sub(pos);
            }
        } else if (!leg.visit && leg.anchor.zone) {
            // Waiting in a common room: a few steps around.
            const fade = Math.min(1, (t - leg.t0) / 0.05, (leg.t1 - t) / 0.05);
            const w = entry.wander + t * 3;
            pos.x += Math.sin(w) * 0.7 * fade;
            pos.z += Math.cos(w * 0.7) * 0.5 * fade;
            dir = new THREE.Vector3(Math.cos(w), 0, -0.5 * Math.sin(w * 0.7));
        }
        return { pos, dir, walking: false, visit: leg.visit || null, cartAt: leg.cartAt || null };
    }

    /** What a person does at `t`: off, open (post to fill), home, walk or visit. */
    activity(personId, t = this.time) {
        const entry = this.figures.get(personId);
        if (!entry) {
            return null;
        }
        const at = this._personAt(entry, t);
        if (!at) {
            return { state: "off", home: entry.home };
        }
        if (entry.person.open) {
            return { state: "open", home: entry.home };
        }
        if (at.walking) {
            return { state: "walk", visit: at.to || null, home: entry.home };
        }
        return at.visit ? { state: "visit", visit: at.visit, home: entry.home } : { state: "home", home: entry.home };
    }

    /** The staff waiting in a common area at `t`, between two visits. */
    areaPeople(areaId, t = this.time) {
        const zoneKey = this.areaViews.get(areaId)?.zoneKey;
        const ids = [];
        if (!zoneKey) {
            return ids;
        }
        for (const [id, entry] of this.figures) {
            if (entry.home.zone === zoneKey && !entry.person.open && this.activity(id, t)?.state === "home") {
                ids.push(id);
            }
        }
        return ids;
    }

    // ============================================================= time/state

    setTime(t, force = false) {
        this.time = t;
        const minute = Math.floor(t * 60);
        if (force || minute !== this._lastMinute) {
            this._lastMinute = minute;
            this._refreshRooms();
        }
    }

    setOverlay(key) {
        this.overlay = key;
        this._refreshRooms();
    }

    setSelected(selection) {
        this.selected = selection;
        if (!selection || selection.kind !== "person" || selection.id !== this.rig.follow) {
            this.rig.follow = null;
            this.followLevel = false;
        }
        this._refreshRooms();
    }

    // ================================================================= levels

    /**
     * Cuts every building at `level`: the floors up to it show, those above
     * hide (null: every floor above the ground). A basement takes the ground,
     * the paths and the car park away. Frames that level unless told not to,
     * in `building` when given.
     */
    setLevel(level, { building = null, frame = true } = {}) {
        if (!this.buildingsMode) {
            return;
        }
        this.followLevel = false;
        this.levelCut = level;
        this._applyLevel();
        if (!frame) {
            return;
        }
        this.rig.follow = null;
        const b = building && this.buildingViews.get(building);
        const floors = b ? b.floors.filter((f) => f.level === level)
            : [...this.buildingViews.values()].flatMap((x) => x.floors.filter((f) => f.level === level));
        if (floors.length === 1) {
            this._frameFloor(floors[0]);
        } else if (floors.length) {
            const { target, radius } = this._frame(floors.map((f) => f.box), -0.6, 0.82, 0.92, floors[0].y0 + SLAB);
            this._aim(target, radius, -0.6, 0.82);
        } else if (b) {
            this._frameBuilding(b);
        } else {
            this.focusOverview();
        }
    }

    _applyLevel(notify = true) {
        if (!this.buildingsMode) {
            return;
        }
        const cut = this.levelCut;
        const underground = cut !== null && cut < 0;
        for (const b of this.buildingViews.values()) {
            let top = null;
            for (const f of b.floors) {
                f.group.visible = cut === null ? f.level >= 0 : f.level <= cut && (underground || f.level >= 0);
                if (f.group.visible) {
                    top = f;
                }
            }
            // Only the top floor shown names its areas: the labels draw over everything.
            for (const f of b.floors) {
                for (const label of f.topLabels) {
                    label.visible = f === top;
                }
            }
            b.label.visible = Boolean(top);
            if (top) {
                b.label.position.y = top.y0 + SLAB + 4.4;
            }
        }
        for (const group of [this.groundGroup, this.paths, this.outside, this.hubGroup]) {
            if (group) {
                group.visible = !underground;
            }
        }
        if (notify) {
            this.onLevel(cut);
        }
    }

    /** Whether somebody at height `y` shows under the level cut. */
    _shownAt(y) {
        const cut = this.levelCut;
        if (cut === null) {
            return y > -1;
        }
        const top = (cut + 1) * STOREY - 0.5;
        return cut < 0 ? y < top : y > -1 && y < top;
    }

    /**
     * The level a followed person is on. In the lift it changes 0.75 m below
     * the next slab: there both cuts draw the person (`_shownAt` keeps them
     * from 1 m under a floor up to 0.5 m under the next), so the cut moves
     * without the person blinking out halfway up the shaft.
     */
    _levelAt(y) {
        return Math.floor((y + 0.75) / STOREY) || 0;
    }

    _refreshRooms() {
        if (!this.data) {
            return;
        }
        const t = this.time;
        let maxLoad = 1;
        const loads = new Map();
        for (const [roomId, view] of this.roomViews) {
            let load = 0;
            for (const bed of view.beds) {
                for (const task of (bed.resident && this.tasksByResident.get(bed.resident.id)) || []) {
                    load += task.minutes;
                }
            }
            loads.set(roomId, load);
            maxLoad = Math.max(maxLoad, load);
        }
        const tmp = new THREE.Color();
        const base = new THREE.Color("#f7f9fd");
        const heavy = new THREE.Color("#1f70fc");
        const badgeRank = ["late", "due", "active", "done"];
        for (const [roomId, view] of this.roomViews) {
            let late = 0;
            let doses = null;
            let falls = 0;
            for (const bed of view.beds) {
                const r = bed.resident;
                if (!r) {
                    bed.blanketMat.color.set("#eef2f8");
                    bed.pin.visible = bed.pill.visible = bed.fall.visible = false;
                    continue;
                }
                const tasks = this.tasksByResident.get(r.id) || [];
                const residentDoses = this.dosesByResident.get(r.id) || [];
                const status = r.away ? "none" : residentStatus(tasks, residentDoses, t);
                bed.blanketMat.color.set(STATUS_COLORS[status]);
                bed.blanketMat.transparent = r.away;
                bed.blanketMat.opacity = r.away ? 0.35 : 1;
                bed.pin.visible = status === "late";
                const badge = r.away ? null : doseBadge(residentDoses, t);
                bed.pill.visible = Boolean(badge);
                if (badge) {
                    bed.pill.material.color.set(STATUS_COLORS[badge]);
                    if (!doses || badgeRank.indexOf(badge) < badgeRank.indexOf(doses)) {
                        doses = badge;
                    }
                }
                const residentFalls = this.fallsByResident.get(r.id) || [];
                bed.fall.visible = residentFalls.some((e) => e.time >= 0 && e.time <= t);
                falls += residentFalls.filter((e) => e.time <= t).length;
                late += tasks.filter((x) => careStatus(x, t) === "late").length
                    + residentDoses.filter((x) => doseStatus(x, t) === "late").length;
            }
            let color = base;
            if (this.overlay === "load") {
                color = tmp.copy(base).lerp(heavy, (loads.get(roomId) / maxLoad) * 0.75);
            } else if (this.overlay === "late") {
                color = tmp.set(late ? (late > 1 ? "#f6a5a7" : "#fbd3d4") : "#f7f9fd");
            } else if (this.overlay === "housekeeping") {
                const state = roomHousekeeping(view.room, this.jobsByRoom.get(roomId) || [], t);
                color = tmp.set({ to_clean: "#fde3b5", to_prepare: "#cfdcff", in_progress: "#bdeef3" }[state] || "#f7f9fd");
            } else if (this.overlay === "doses") {
                color = tmp.set({ late: "#f6a5a7", due: "#fde3b5", active: "#cfdcff", done: "#cdebd9" }[doses] || "#f7f9fd");
            } else if (this.overlay === "falls") {
                color = tmp.set(falls ? (falls > 1 ? "#f8c27a" : "#fde3b5") : "#f7f9fd");
            }
            view.floorMat.color.copy(color);
            view.selected = Boolean(this.selected && this.selected.kind === "room" && this.selected.id === roomId);
        }
    }

    /** Daylight from the real sunrise and sunset; warm lights at night. */
    _lighting(t, lit) {
        const tod = ((t % 24) + 24) % 24;
        const { sunrise, sunset } = this.sunTimes;
        const day = smooth(sunrise - 0.7, sunrise + 0.7, tod) * (1 - smooth(sunset - 0.7, sunset + 0.7, tod));
        const dusk = Math.max(0, 1 - Math.abs(tod - sunrise) / 1.2) + Math.max(0, 1 - Math.abs(tod - sunset) / 1.2);
        const night = 1 - day;
        if (this._lastLight !== Math.round(tod * 120) || lit.size !== this._lastLit) {
            this._lastLight = Math.round(tod * 120);
            this._lastLit = lit.size;
            this.background.set("#0d1a36").lerp(new THREE.Color("#f4f8ff"), day);
            this.scene.fog.color.copy(this.background);
            this.hemi.intensity = 0.62 + 1.0 * day;
            this.hemi.color.set("#8093c9").lerp(new THREE.Color("#ffffff"), day);
            this.hemi.groundColor.set("#1b2440").lerp(new THREE.Color("#c9d6ee"), day);
            const c = this.siteCenter || new THREE.Vector3();
            if (day > 0.02) {
                const angle = Math.PI * Math.min(1, Math.max(0, (tod - sunrise) / (sunset - sunrise)));
                this.sun.position.set(c.x - Math.cos(angle) * 140, 40 + Math.sin(angle) * 110, c.z + 70);
                this.sun.color.set("#ffffff").lerp(new THREE.Color("#ffc58f"), Math.min(1, dusk) * 0.8);
                this.sun.intensity = 0.3 + 1.4 * day;
            } else {
                this.sun.position.set(c.x + 60, 140, c.z - 40);
                this.sun.color.set("#9fb4ff");
                this.sun.intensity = 0.45;
            }
            this.sun.target.position.copy(c);
            const m = this.materials;
            m.ground.color.set("#22325a").lerp(new THREE.Color("#eaf0fa"), day);
            m.lawn.color.set("#26384f").lerp(new THREE.Color("#dfeadb"), day);
            m.path.emissiveIntensity = night * 0.3;
            m.line.emissiveIntensity = night * 0.9;
            m.deskTop.emissiveIntensity = night * 0.8;
            m.bulb.emissiveIntensity = night * 2.2;
        }
        for (const [roomId, view] of this.roomViews) {
            view.floorMat.emissive.set(view.selected ? "#0f43ff" : "#ffc773");
            view.floorMat.emissiveIntensity = view.selected ? 0.3 : lit.has(roomId) ? 0.6 * night : 0;
        }
        for (const [areaId, view] of this.areaViews) {
            const selected = this.selected?.kind === "area" && this.selected.id === areaId;
            view.floorMat.emissive.set("#0f43ff");
            view.floorMat.emissiveIntensity = selected ? 0.3 : 0;
        }
    }

    // ================================================================ editing

    /**
     * The edit mode of the plan: nobody walks, the light is the one of noon,
     * every car is parked, and a drag moves a building, the car park or the
     * walkway (all floors shown) or a room along its corridor (a floor
     * picked). Each drop goes to `onEdit`; the caller rebuilds the scene from
     * its own draft of the plan.
     */
    setEditing(on) {
        this.editing = on;
        this.editSelection = null;
        this._lastLight = null;
        this._editMarker();
        this.renderer.domElement.style.cursor = "grab";
    }

    setEditSelection(key) {
        this.editSelection = key;
        this._editMarker();
    }

    /** Where everything stands now, as the plan would keep it. */
    planNow() {
        const views = [...this.buildingViews.values()];
        return {
            buildings: views.map((b) => ({ id: b.id, key: b.key, place: this.placeOf(b.key) })),
            rooms: views.flatMap((b) => b.floors.flatMap((f) => f.rooms.map((r) => ({ id: r.id, cell: { ...r._cell } })))),
            walkway: this.mainZ,
            parking: this.parking ? this.placeOf("parking") : null,
            objects: (this.objects || []).map((o) => this.placeOf(o.key)),
            floors: [...this.floorById.values()].filter((f) => f.free)
                .map((f) => ({ id: f.id, plan: { free: true, spaces: f.free.spaces.map((s) => this._spaceCopy(s)) } })),
        };
    }

    /** The floor and the space of a `space-<floor id>-<rank>` key, or null. */
    _spaceOf(key) {
        const [, floorId, index] = key.split("-");
        const f = this.floorById.get(Number(floorId));
        const s = f?.free?.spaces[Number(index)];
        return s ? { f, s, index: Number(index) } : null;
    }

    /** The place of a building or of the car park turned a quarter clockwise around its middle. */
    rotatedPlace(key) {
        const now = this.placeOf(key);
        if (!now) {
            return null;
        }
        if (key.startsWith("space-")) {
            // A quarter turn on itself: width and depth swap, the doors go round.
            return {
                ...now, w: now.d, d: now.w,
                doors: now.doors.map((door) => ({ side: TURNED[door.side], at: door.side === "e" || door.side === "w" ? -door.at : door.at })),
            };
        }
        if (key.startsWith("object-")) {
            return { ...now, angle: (now.angle + 270) % 360 };
        }
        let origin;
        let angle;
        let r;
        if (key === "parking") {
            const { w, d } = lotSize(this.parking);
            [origin, angle, r] = [this.parking, this.parking.angle, { x0: -1, x1: 1 + w, z0: -d / 2, z1: d / 2 }];
        } else {
            const b = this.buildingViews.get(key);
            [origin, angle, r] = [b.origin, b.angle, b.local];
            if (b.flip) {
                r = { ...r, z0: -b.local.z1, z1: -b.local.z0 };
            }
        }
        const cx = (r.x0 + r.x1) / 2;
        const cz = (r.z0 + r.z1) / 2;
        const middle = toWorld(origin, angle, cx, 0, cz);
        const turned = ((angle || 0) + 270) % 360;
        const offset = toWorld({ x: 0, z: 0 }, turned, cx, 0, cz);
        return { ...now, x: middle.x - offset.x, z: middle.z - offset.z, angle: turned };
    }

    /** The place of a building, the car park or an object as the plan keeps it, or null. */
    placeOf(key) {
        if (key === "parking") {
            const p = this.parking;
            if (!p) {
                return null;
            }
            const { cols, rows } = lotSize(p);
            return { x: p.x, z: p.z, angle: p.angle || 0, cols, rows };
        }
        if (key?.startsWith("object-")) {
            const o = (this.objects || []).find((item) => item.key === key);
            return o ? { kind: o.kind, x: o.x, z: o.z, angle: o.angle } : null;
        }
        if (key?.startsWith("space-")) {
            const found = this._spaceOf(key);
            return found ? this._spaceCopy(found.s) : null;
        }
        const b = this.buildingViews.get(key);
        if (!b) {
            return null;
        }
        const place = { x: b.origin.x, z: b.origin.z, angle: b.angle || 0 };
        return b.flip ? { ...place, flip: true } : place;
    }

    /** Two things of the plan too close to each other, by name ({a, b}), or null. */
    conflicts() {
        if (!this.buildingsMode) {
            return null;
        }
        const things = [...this.buildingViews.values()].map((b) => ({ name: b.name, rect: this._rectOf(b) }));
        if (this.parking) {
            things.push({ name: this.labels.parking || "P", rect: this._parkingRect() });
        }
        if (this.hubRect) {
            things.push({ name: this.labels.commonAreas || "—", rect: this.hubRect, onWalkway: true });
        }
        const walkway = { minX: -Infinity, maxX: Infinity, minZ: this.mainZ - 1.1, maxZ: this.mainZ + 1.1 };
        // An object never stands in a building, on the car park or on another one; lamps, benches and paths go anywhere.
        const solid = things.length;
        for (const o of this.objects || []) {
            if (OBJECTS_ANYWHERE.has(o.kind)) {
                continue;
            }
            const rect = this._objectRect(o);
            const name = this.labels.objects?.[o.kind] || o.kind;
            const hit = things.find((t, i) => overlap(t.rect, rect, i < solid ? 0.3 : 0));
            if (hit) {
                return { a: name, b: hit.name };
            }
            if (overlap(rect, walkway, 0.3)) {
                return { a: name, b: this.labels.walkway || "-" };
            }
            things.push({ name, rect });
        }
        for (const b of this.buildingViews.values()) {
            for (const f of b.floors.filter((x) => x.free)) {
                const spaces = f.free.spaces;
                for (let i = 0; i < spaces.length; i++) {
                    for (let j = i + 1; j < spaces.length; j++) {
                        if (overlaps(spaces[i], spaces[j])) {
                            return { a: this._spaceName(f, spaces[i]), b: this._spaceName(f, spaces[j]) };
                        }
                    }
                }
                if (b.lift && !(spaces.some((s) => inside(s, LIFT_X, 0, 0.3)) && spaces.some((s) => inside(s, LIFT_X, LIFT_Z, 0.5)))) {
                    return { code: "lift", floor: f.name || this.labels.groundFloor || b.name };
                }
                if (f.level === 0 && !b.exitLocal) {
                    return { code: "exit", building: b.name };
                }
            }
        }
        for (let i = 0; i < solid; i++) {
            for (let j = i + 1; j < solid; j++) {
                if (overlap(things[i].rect, things[j].rect, 2.5)) {
                    return { a: things[i].name, b: things[j].name };
                }
            }
            if (!things[i].onWalkway && overlap(things[i].rect, walkway, 0.5)) {
                return { a: things[i].name, b: this.labels.walkway || "—" };
            }
        }
        return null;
    }

    /** The selected building or car park, framed in blue. */
    _editMarker() {
        if (this.editHelper) {
            this.scene.remove(this.editHelper);
            this.editHelper.traverse((o) => {
                o.geometry?.dispose();
                o.material?.dispose();
            });
            this.editHelper = null;
        }
        const key = this.editing && this.editSelection;
        const b = key && key !== "parking" ? this.buildingViews.get(key) : null;
        const object = key && key.startsWith("object-") && (this.objects || []).find((o) => o.key === key);
        const space = key && key.startsWith("space-") && this._spaceOf(key);
        const box = object ? new THREE.Box3().setFromObject(object.group).expandByScalar(0.3)
            : space ? boxOf(this._bRect(space.f.building, space.s.x - space.s.w / 2, space.s.x + space.s.w / 2,
                space.s.z - space.s.d / 2, space.s.z + space.s.d / 2), space.f.y0 + SLAB, space.f.y0 + SLAB + 1.4)
            : key === "parking" && this.parking ? boxOf(this._parkingRect(), 0, 2.2) : b?.box.clone();
        if (!box) {
            return;
        }
        const group = new THREE.Group();
        group.add(new THREE.Box3Helper(box, 0x0f43ff));
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const floor = new THREE.Mesh(
            new THREE.PlaneGeometry(size.x + 1, size.z + 1),
            new THREE.MeshBasicMaterial({ color: "#0f43ff", transparent: true, opacity: 0.14, depthWrite: false })
        );
        floor.rotation.x = -Math.PI / 2;
        floor.position.set(center.x, box.min.y + 0.04, center.z);
        group.add(floor);
        this.scene.add(group);
        this.editHelper = group;
    }

    /** What a press at `e` grabs in the edit mode, or null. */
    _editTarget(e) {
        this._ray(e);
        for (const hit of this.raycaster.intersectObject(this.root, true)) {
            if (hit.object.isSprite || !this._visibleChain(hit.object)) {
                continue;
            }
            let o = hit.object;
            while (o && !o.userData.editKey) {
                o = o.parent;
            }
            if (!o) {
                return null; // the lawn, a tree or a path hides what is behind it
            }
            const key = o.userData.editKey;
            const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y);
            const grab = { key, plane, start: hit.point.clone(), object: o, origin: o.position.clone(), dx: 0, dz: 0 };
            if (key === "walkway" || key === "parking") {
                return { ...grab, kind: key };
            }
            if (key.startsWith("object-")) {
                return { ...grab, kind: "object" };
            }
            const b = this.buildingViews.get(key);
            if (this.levelCut === null) {
                return b ? { ...grab, kind: "building", building: b } : null;
            }
            // A floor picked: its rooms move, the building stays.
            const f = b?.floors.find((x) => x.level === this.levelCut);
            if (!f || hit.point.y < f.y0 - 0.2 || hit.point.y > f.y0 + 3.4) {
                return null;
            }
            const local = b.group.worldToLocal(hit.point.clone());
            if (f.free) {
                // A drawn floor: any of its spaces moves on it.
                let index = spaceAt(f.free.spaces, local.x, local.z);
                if (index < 0) {
                    index = spaceAt(f.free.spaces, local.x, local.z, 0.4); // its wall, from outside
                }
                if (index < 0) {
                    return null;
                }
                const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(f.y0 + SLAB));
                const at = this.raycaster.ray.intersectPlane(plane, new THREE.Vector3()) || hit.point.clone();
                return { ...grab, kind: "space", key: `space-${f.id}-${index}`, building: b, floor: f, index, plane,
                    start: b.group.worldToLocal(at.clone()) };
            }
            const room = f.rooms.find((r) => Math.abs(local.x - (BHUB + r._cell.slot * ROOM_W + ROOM_W / 2)) <= ROOM_W / 2
                && Math.abs(local.z - r._cell.side * (CORRIDOR / 2 + ROOM_D / 2)) <= ROOM_D / 2);
            if (!room) {
                // A common area: it changes places with the others of its floor.
                const cell = f.cells.find((c) => local.x >= c.x0 && local.x <= c.x0 + c.width && Math.abs(local.z) <= b.depth / 2 + 0.5);
                if (!cell) {
                    return null;
                }
                const y = f.y0 + SLAB;
                return { ...grab, kind: "area", building: b, floor: f, cell, target: null,
                    plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -y) };
            }
            const y = f.y0 + SLAB;
            const start = hit.point.clone();
            this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), start);
            return { ...grab, kind: "room", building: b, floor: f, room, cell: null, start,
                plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -y) };
        }
        return null;
    }

    _ray(e) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        this.raycaster.setFromCamera(this.pointer, this.camera);
    }

    _editDrag(grab, e) {
        this._ray(e);
        const p = this.raycaster.ray.intersectPlane(grab.plane, new THREE.Vector3());
        if (!p) {
            return;
        }
        if (grab.kind === "room") {
            this._roomTarget(grab, p);
            return;
        }
        if (grab.kind === "area") {
            this._areaTarget(grab, p);
            return;
        }
        if (grab.kind === "space") {
            this._spaceTarget(grab, p);
            return;
        }
        grab.dx = grab.kind === "walkway" ? 0 : snap(p.x - grab.start.x);
        grab.dz = snap(p.z - grab.start.z);
        grab.object.position.set(grab.origin.x + grab.dx, grab.origin.y, grab.origin.z + grab.dz);
        if (this.editHelper && this.editSelection === grab.key) {
            this.editHelper.position.set(grab.dx, 0, grab.dz);
        }
    }

    /** The cell a room dragged to `p` would take: either side of its corridor, up to one past the last room. */
    _roomTarget(grab, p) {
        const { building: b, floor: f } = grab;
        const local = b.group.worldToLocal(p.clone());
        const slot = Math.floor((local.x - BHUB) / ROOM_W);
        const inside = slot >= 0 && slot <= f.slots && Math.abs(local.z) <= b.depth / 2 + 2;
        grab.cell = inside ? { side: local.z < 0 ? -1 : 1, slot } : null;
        if (!grab.marker) {
            grab.marker = new THREE.Mesh(
                new THREE.BoxGeometry(ROOM_W - 0.3, 0.5, ROOM_D - 0.3),
                new THREE.MeshBasicMaterial({ color: "#0f43ff", transparent: true, opacity: 0.35, depthWrite: false })
            );
            f.group.add(grab.marker);
        }
        grab.marker.visible = Boolean(grab.cell);
        if (grab.cell) {
            const { side } = grab.cell;
            grab.marker.position.set(BHUB + slot * ROOM_W + ROOM_W / 2, SLAB + 0.3, side * (CORRIDOR / 2 + ROOM_D / 2));
        }
    }

    /** Where a dragged space would land on its floor, by half metres, framed in blue. */
    _spaceTarget(grab, p) {
        const { building: b, floor: f } = grab;
        const s = f.free.spaces[grab.index];
        const local = b.group.worldToLocal(p.clone());
        grab.dx = snap(local.x - grab.start.x);
        grab.dz = snap(local.z - grab.start.z);
        if (!grab.marker) {
            grab.marker = new THREE.Mesh(
                new THREE.BoxGeometry(Math.max(0.3, s.w - 0.2), 0.5, Math.max(0.3, s.d - 0.2)),
                new THREE.MeshBasicMaterial({ color: "#0f43ff", transparent: true, opacity: 0.35, depthWrite: false })
            );
            f.group.add(grab.marker);
        }
        grab.marker.position.set(s.x + grab.dx, SLAB + 0.3, s.z + grab.dz);
    }

    /** The common area a dragged one would take the place of, framed in blue. */
    _areaTarget(grab, p) {
        const { building: b, floor: f } = grab;
        const local = b.group.worldToLocal(p.clone());
        const target = f.cells.find((c) => local.x >= c.x0 && local.x <= c.x0 + c.width && Math.abs(local.z) <= b.depth / 2 + 2);
        grab.target = target && target !== grab.cell ? target : null;
        if (!grab.marker) {
            grab.marker = new THREE.Mesh(
                new THREE.BoxGeometry(1, 0.5, b.depth - 0.3),
                new THREE.MeshBasicMaterial({ color: "#0f43ff", transparent: true, opacity: 0.35, depthWrite: false })
            );
            f.group.add(grab.marker);
        }
        grab.marker.visible = Boolean(grab.target);
        if (grab.target) {
            grab.marker.scale.x = grab.target.width - 0.3;
            grab.marker.position.set(grab.target.x0 + grab.target.width / 2, SLAB + 0.3, 0);
        }
    }

    _editDrop(grab) {
        if (grab.kind === "space") {
            this._editCancel(grab);
            if (grab.dx || grab.dz) {
                const s = grab.floor.free.spaces[grab.index];
                this.onEdit({ type: "move", key: grab.key, place: { ...this._spaceCopy(s), x: s.x + grab.dx, z: s.z + grab.dz } });
            }
            return;
        }
        if (grab.kind === "area") {
            this._editCancel(grab);
            if (grab.target) {
                // Dropped on another area: it takes that place, the others close up.
                const ids = grab.floor.cells.map((c) => c.area.id).filter((id) => id !== grab.cell.area.id);
                const at = grab.floor.cells.indexOf(grab.target);
                ids.splice(at, 0, grab.cell.area.id); // moving right, it lands after the target; left, before
                this.onEdit({ type: "areas", ids });
            }
            return;
        }
        if (grab.kind === "room") {
            this._editCancel(grab);
            const cell = grab.cell;
            const from = grab.room._cell;
            if (cell && (cell.side !== from.side || cell.slot !== from.slot)) {
                const other = grab.floor.rooms.find((r) => r._cell.side === cell.side && r._cell.slot === cell.slot);
                this.onEdit({ type: "room", roomId: grab.room.id, cell, swap: other ? { id: other.id, cell: { ...from } } : null });
            }
            return;
        }
        if (!grab.dx && !grab.dz) {
            this._editCancel(grab);
            return;
        }
        if (grab.kind === "walkway") {
            this.onEdit({ type: "walkway", z: this.mainZ + grab.dz });
            return;
        }
        const now = this.placeOf(grab.key);
        this.onEdit({ type: "move", key: grab.key, place: { ...now, x: now.x + grab.dx, z: now.z + grab.dz } });
    }

    /** A drag let go of without a change: everything back where it was. */
    _editCancel(grab) {
        if (grab.marker) {
            grab.marker.removeFromParent();
            grab.marker.geometry.dispose();
            grab.marker.material.dispose();
            grab.marker = null;
        }
        if (!["room", "area", "space"].includes(grab.kind)) {
            grab.object.position.copy(grab.origin);
        }
        this.editHelper?.position.set(0, 0, 0);
    }

    // ================================================================= camera

    focusOverview(instant = false) {
        if (this.overview?.length) {
            this.rig.follow = null;
            const { target, radius } = this._frame(this.overview, -0.6, 0.82);
            this._aim(target, radius, -0.6, 0.82, instant);
        }
    }

    focusWing(sectorId) {
        if (this.buildingsMode) {
            this._focusSectorRooms(sectorId || false);
            return;
        }
        const wing = this.wingByKey.get(sectorId ? `sector-${sectorId}` : "sector-none");
        if (wing) {
            this.rig.follow = null;
            const { target, radius } = this._frame([wing.box], -0.35, 0.75, 0.86);
            this._aim(target, Math.max(18, radius), -0.35, 0.75);
        }
    }

    /** Buildings mode: the rooms of a sector, on the floor holding most of them. */
    _focusSectorRooms(sectorId) {
        const byFloor = new Map();
        for (const v of this.roomViews.values()) {
            if ((v.room.sector_id || false) === sectorId) {
                if (!byFloor.has(v.wingKey)) {
                    byFloor.set(v.wingKey, []);
                }
                byFloor.get(v.wingKey).push(v);
            }
        }
        const [floorKey, views] = [...byFloor].sort((x, y) => y[1].length - x[1].length)[0] || [];
        const wing = floorKey && this.wingByKey.get(floorKey);
        if (!wing) {
            return;
        }
        this.rig.follow = null;
        this.followLevel = false;
        this.levelCut = wing.level;
        this._applyLevel();
        const size = new THREE.Vector3(ROOM_W + 1, 3, ROOM_D + 1);
        const boxes = views.map((v) => new THREE.Box3().setFromCenterAndSize(v.center, size));
        const { target, radius } = this._frame(boxes, -0.35, 0.75, 0.86, wing.origin.y + SLAB);
        this._aim(target, Math.max(18, radius), -0.35, 0.75);
    }

    /** One building: the floor at the level cut when it has one, else all its floors. */
    focusBuilding(key, { whole = false } = {}) {
        const b = this.buildingViews.get(key);
        if (!b) {
            return;
        }
        this.rig.follow = null;
        this.followLevel = false;
        const floor = whole || this.levelCut === null ? null : b.floors.find((f) => f.level === this.levelCut);
        if (floor) {
            this._frameFloor(floor);
            return;
        }
        if (this.levelCut !== null) {
            this.levelCut = null;
            this._applyLevel();
        }
        this._frameBuilding(b);
    }

    focusFloor(key, level) {
        const floor = this.buildingViews.get(key)?.floors.find((f) => f.level === level);
        if (!floor) {
            return;
        }
        this.rig.follow = null;
        this.followLevel = false;
        this.levelCut = level;
        this._applyLevel();
        this._frameFloor(floor);
    }

    focusArea(areaId) {
        const zone = this.zones.get(this.areaViews.get(areaId)?.zoneKey);
        if (!zone) {
            return;
        }
        this.rig.follow = null;
        this.followLevel = false;
        this.levelCut = zone.level;
        this._applyLevel();
        const theta = this.rig.want.theta;
        const { target, radius } = this._frame([zone.box], theta, 0.75, 0.6, zone.lobby.y);
        this._aim(target, Math.max(16, radius), theta, 0.75);
    }

    _frameFloor(floor) {
        const { target, radius } = this._frame([floor.box], -0.35, 0.78, 0.86, floor.y0 + SLAB);
        this._aim(target, Math.max(18, radius), -0.35, 0.78);
    }

    _frameBuilding(b) {
        const shown = b.floors.filter((f) => f.group.visible).map((f) => f.box);
        const { target, radius } = this._frame(shown.length ? shown : [b.box], -0.45, 0.8, 0.86);
        this._aim(target, Math.max(22, radius), -0.45, 0.8);
    }

    focusZones() {
        const boxes = [...this.zones.values()].map((z) => z.box);
        if (boxes.length) {
            this.rig.follow = null;
            const { target, radius } = this._frame(boxes, 0.2, 0.8, 0.86);
            this._aim(target, Math.max(24, radius), 0.2, 0.8);
        }
    }

    focusRoom(roomId) {
        const view = this.roomViews.get(roomId);
        if (view) {
            this.rig.follow = null;
            const level = this.wingByKey.get(view.wingKey)?.level;
            if (this.buildingsMode && level !== undefined) {
                this.followLevel = false;
                this.levelCut = level;
                this._applyLevel();
            }
            this._aim(view.center, 16, this.rig.want.theta, 0.7);
        }
    }

    focusPerson(personId) {
        if (this.figures.has(personId)) {
            this.rig.follow = personId;
            // By building, the cut follows the person from floor to floor.
            this.followLevel = this.buildingsMode;
            this.rig.want.radius = Math.min(this.rig.want.radius, 18);
            this.rig.want.phi = 0.72;
        }
    }

    /** Where to aim (at height `aimY`), and from how far, so `boxes` fill the area the panels leave free. */
    _frame(boxes, theta, phi, margin = 0.92, aimY = 0) {
        const points = [];
        for (const box of boxes) {
            for (const x of [box.min.x, box.max.x]) {
                for (const y of [box.min.y, box.max.y]) {
                    for (const z of [box.min.z, box.max.z]) {
                        points.push(new THREE.Vector3(x, y, z));
                    }
                }
            }
        }
        const target = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3()).setY(aimY);
        const { clientWidth: w, clientHeight: h } = this.container;
        if (!w || !h || !points.length) {
            return { target, radius: 90 };
        }
        const { left, right, top, bottom } = this.insets;
        let [x0, x1, y0, y1] = [(2 * left) / w - 1, 1 - (2 * right) / w, (2 * bottom) / h - 1, 1 - (2 * top) / h];
        if (x1 - x0 < 0.3 || y1 - y0 < 0.3) {
            [x0, x1, y0, y1] = [-1, 1, -1, 1]; // the panels cover nearly everything: use the whole canvas
        }
        const area = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: ((x1 - x0) / 2) * margin, hy: ((y1 - y0) / 2) * margin };
        const cam = this.camera.clone();
        cam.updateProjectionMatrix();
        const p = new THREE.Vector3();
        const extent = (r) => {
            cam.position.set(
                target.x + r * Math.sin(phi) * Math.sin(theta),
                target.y + r * Math.cos(phi),
                target.z + r * Math.sin(phi) * Math.cos(theta)
            );
            cam.lookAt(target);
            cam.updateMatrixWorld();
            const e = { ax: Infinity, bx: -Infinity, ay: Infinity, by: -Infinity, behind: false };
            for (const point of points) {
                p.copy(point).project(cam);
                e.behind ||= p.z >= 1;
                e.ax = Math.min(e.ax, p.x);
                e.bx = Math.max(e.bx, p.x);
                e.ay = Math.min(e.ay, p.y);
                e.by = Math.max(e.by, p.y);
            }
            return e;
        };
        const search = () => {
            let [lo, hi] = [4, 1400];
            for (let i = 0; i < 22; i++) {
                const mid = (lo + hi) / 2;
                const e = extent(mid);
                if (!e.behind && e.bx - e.ax <= 2 * area.hx && e.by - e.ay <= 2 * area.hy) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            return hi;
        };
        // Fit, then slide the aim so the buildings sit in the middle of the free area, and fit again.
        let radius = search();
        const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), -aimY);
        const ray = new THREE.Raycaster();
        const onGround = (x, y) => {
            ray.setFromCamera(new THREE.Vector2(x, y), cam);
            return ray.ray.intersectPlane(ground, new THREE.Vector3());
        };
        for (let i = 0; i < 3; i++) {
            const e = extent(radius);
            const from = onGround(area.cx, area.cy);
            const to = onGround((e.ax + e.bx) / 2, (e.ay + e.by) / 2);
            if (!from || !to) {
                break;
            }
            target.add(to.sub(from)).setY(aimY);
            radius = search();
        }
        return { target, radius };
    }

    /** The panels over the canvas, in pixels: the camera aims at the middle of what they leave free. */
    setInsets(insets) {
        this.insets = { ...this.insets, ...insets };
        this._resize();
    }

    _aim(target, radius, theta, phi, instant = false) {
        const w = this.rig.want;
        w.target.copy(target);
        Object.assign(w, { radius, theta, phi });
        if (instant) {
            this.rig.target.copy(target);
            Object.assign(this.rig, { radius, theta, phi });
        }
    }

    _bindPointer() {
        const el = this.container;
        let drag = null;
        el.addEventListener("contextmenu", (e) => e.preventDefault());
        el.addEventListener("pointerdown", (e) => {
            // Right or middle button, or Shift, Ctrl or Space held: the view slides instead of turning.
            const pan = e.button === 1 || e.button === 2 || e.shiftKey || e.ctrlKey || e.metaKey || this.panKey;
            drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false, pan };
            if (this.editing && e.button === 0 && !pan) {
                drag.grab = this._editTarget(e);
                if (drag.grab && ["building", "parking", "object", "space"].includes(drag.grab.kind)) {
                    this.onEdit({ type: "select", key: drag.grab.key });
                } else if (drag.grab && (drag.grab.kind === "room" || drag.grab.kind === "area")) {
                    // A floor laid out along its corridor: its building, for « Free plan ».
                    this.onEdit({ type: "select", key: drag.grab.building.key });
                }
            }
            try {
                el.setPointerCapture(e.pointerId);
            } catch {
                // a pointer the browser no longer tracks: the drag works without capture
            }
        });
        el.addEventListener("pointermove", (e) => {
            if (drag && e.buttons === 0) {
                if (drag.grab) {
                    this._editCancel(drag.grab);
                }
                drag = null; // the button went up somewhere we did not hear
            }
            if (!drag) {
                this._hover(e);
                return;
            }
            const dx = e.clientX - drag.x;
            const dy = e.clientY - drag.y;
            if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) {
                drag.moved = true;
                this.onInteract();
                this.onHover(null);
            }
            if (drag.grab) {
                if (drag.moved) {
                    this._editDrag(drag.grab, e);
                }
                return;
            }
            drag.x = e.clientX;
            drag.y = e.clientY;
            if (drag.pan) {
                this.panBy(dx, dy);
            } else {
                this.turnBy(dx, dy);
            }
        });
        el.addEventListener("pointerup", (e) => {
            if (drag?.grab) {
                if (drag.moved) {
                    this._editDrop(drag.grab);
                } else {
                    this._editCancel(drag.grab);
                }
            } else if (drag && !drag.moved && drag.button === 0) {
                if (this.editing) {
                    this.onEdit({ type: "select", key: null });
                } else {
                    this.onSelect(this._pick(e));
                }
            }
            drag = null;
        });
        el.addEventListener("pointercancel", () => {
            if (drag?.grab) {
                this._editCancel(drag.grab);
            }
            drag = null;
        });
        el.addEventListener("dblclick", (e) => {
            // On a drawn floor, a double-click by a wall opens a door there, or closes it.
            if (!this.editing || this.levelCut === null) {
                return;
            }
            const grab = this._editTarget(e);
            if (grab?.kind === "space") {
                const s = grab.floor.free.spaces[grab.index];
                this.onEdit({ type: "door", key: grab.key, ...doorNear(s, grab.start.x, grab.start.z) });
            }
        });
        el.addEventListener("pointerleave", () => this.onHover(null));
        el.addEventListener("wheel", (e) => {
            e.preventDefault();
            this.onInteract();
            this.zoomBy(Math.sign(e.deltaY));
        }, { passive: false });
    }

    /** The view slides over the ground by so many pixels (a drag, or the arrow keys). */
    panBy(dx, dy) {
        const w = this.rig.want;
        this.rig.follow = null;
        const k = w.radius / 900;
        const right = new THREE.Vector3(Math.cos(w.theta), 0, -Math.sin(w.theta));
        const forward = new THREE.Vector3(Math.sin(w.theta), 0, Math.cos(w.theta));
        w.target.addScaledVector(right, -dx * k).addScaledVector(forward, -dy * k);
    }

    /** The view turns around its target, and tilts. */
    turnBy(dx, dy) {
        const w = this.rig.want;
        w.theta -= dx * 0.005;
        w.phi = Math.min(1.45, Math.max(0.2, w.phi - dy * 0.004));
    }

    zoomBy(sign) {
        const w = this.rig.want;
        w.radius = Math.min(600, Math.max(7, w.radius * (1 + sign * 0.12)));
    }

    /** Space or Ctrl held: a left drag slides the view. */
    setPanKey(on) {
        this.panKey = on;
        this.renderer.domElement.style.cursor = on ? "grab" : "";
    }

    /**
     * The place of a building or of the car park moved by whole metres along
     * the screen: "right" is the ground axis nearest to the right of the screen.
     */
    nudgedPlace(key, right, down) {
        const theta = this.rig.want.theta;
        const axis = (x, z) => (Math.abs(x) >= Math.abs(z) ? [Math.sign(x), 0] : [0, Math.sign(z)]);
        const [rx, rz] = axis(Math.cos(theta), -Math.sin(theta));
        const [fx, fz] = axis(Math.sin(theta), Math.cos(theta));
        const now = this.placeOf(key);
        if (!now) {
            return null;
        }
        const dx = rx * right + fx * down;
        const dz = rz * right + fz * down;
        if (key.startsWith("space-")) {
            // The same step on the screen, read in the frame of the building.
            const g = this._spaceOf(key).f.building.group;
            const zero = g.worldToLocal(new THREE.Vector3(0, 0, 0));
            const step = g.worldToLocal(new THREE.Vector3(dx, 0, dz)).sub(zero);
            return { ...now, x: snap(now.x + step.x), z: snap(now.z + step.z) };
        }
        return { ...now, x: snap(now.x + dx), z: snap(now.z + dz) };
    }

    _pick(e) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.pickables, false).filter((h) => this._visibleChain(h.object));
        const hit = hits.find((h) => h.object.userData.pick.kind === "person") || hits[0];
        return hit ? { ...hit.object.userData.pick } : null;
    }

    _visibleChain(object) {
        for (let o = object; o; o = o.parent) {
            if (!o.visible) {
                return false;
            }
        }
        return true;
    }

    _hover(e) {
        if (this.editing) {
            // What a press would grab, at most twenty times a second.
            const now = performance.now();
            if (now - (this._hoverAt || 0) > 50) {
                this._hoverAt = now;
                this.renderer.domElement.style.cursor = this._editTarget(e) ? "move" : "grab";
            }
            return;
        }
        const pick = this._pick(e);
        this.renderer.domElement.style.cursor = pick ? "pointer" : "grab";
        const rect = this.container.getBoundingClientRect();
        this.onHover(pick ? { ...pick, x: e.clientX - rect.left, y: e.clientY - rect.top } : null);
    }

    // =================================================================== loop

    onTick(callback) {
        this.tickCallbacks.push(callback);
    }

    _resize() {
        const { clientWidth: w, clientHeight: h } = this.container;
        if (!w || !h) {
            return;
        }
        this.renderer.setSize(w, h, false);
        this.renderer.domElement.style.width = "100%";
        this.renderer.domElement.style.height = "100%";
        this.camera.aspect = w / h;
        const { left, right, top, bottom } = this.insets;
        const dx = (left - right) / 2;
        const dy = (top - bottom) / 2;
        if (dx || dy) {
            this.camera.setViewOffset(w, h, -dx, -dy, w, h);
        } else {
            this.camera.clearViewOffset();
        }
        this.camera.updateProjectionMatrix();
    }

    _updatePeople(elapsed) {
        const t = this.time;
        const lit = new Set();
        if (this.editing) {
            // Editing the plan: nobody walks, every car is parked.
            for (const { fig, carts, ring } of this.figures.values()) {
                fig.group.visible = ring.visible = false;
                for (const cart of Object.values(carts)) {
                    cart.visible = false;
                }
            }
            for (const car of this.cars || []) {
                car.visible = true;
            }
            return lit;
        }
        let present = 0;
        for (const entry of this.figures.values()) {
            const { fig, carts, ring, person } = entry;
            const at = this._personAt(entry, t);
            ring.visible = false;
            for (const cart of Object.values(carts)) {
                cart.visible = false;
            }
            if (!at) {
                fig.group.visible = false;
                continue;
            }
            if (!person.open) {
                present++;
            }
            if (at.visit) {
                lit.add(at.visit.roomId);
            }
            const selected = Boolean(this.selected && this.selected.kind === "person" && this.selected.id === person.id);
            if (selected && this.rig.follow === person.id) {
                this.rig.want.target.copy(at.pos);
                const level = this.followLevel ? this._levelAt(at.pos.y) : this.levelCut;
                if (level !== this.levelCut) {
                    this.levelCut = level;
                    this._applyLevel();
                }
            }
            // Above the level cut (or under the ground): not drawn.
            fig.group.visible = this._shownAt(at.pos.y);
            if (!fig.group.visible) {
                continue;
            }
            fig.group.position.copy(at.pos);
            if (at.dir && at.dir.x * at.dir.x + at.dir.z * at.dir.z > 1e-6) {
                const target = Math.atan2(at.dir.x, at.dir.z);
                const delta = target - fig.group.rotation.y;
                fig.group.rotation.y += Math.atan2(Math.sin(delta), Math.cos(delta)) * 0.35;
            }
            poseFigure(fig, {
                walk: at.walking && !at.lift ? 1 : 0, care: Boolean(at.visit && at.visit.kind !== "clean"), elapsed,
            });
            const kind = at.walking ? at.cart : at.visit && at.visit.kind !== "care" ? at.visit.kind : at.cartAt?.kind;
            const cart = kind && carts[kind];
            if (cart) {
                if (at.walking) {
                    const a = fig.group.rotation.y;
                    cart.position.set(at.pos.x + Math.sin(a) * 0.75, at.pos.y, at.pos.z + Math.cos(a) * 0.75);
                    cart.rotation.y = a;
                    cart.visible = true;
                } else {
                    const view = this.roomViews.get(at.visit ? at.visit.roomId : at.cartAt.roomId);
                    if (view) {
                        cart.position.copy(view.cartSpot);
                        cart.rotation.y = 0;
                        cart.visible = true;
                    }
                }
            }
            if (selected) {
                ring.visible = true;
                ring.position.set(at.pos.x, at.pos.y + 0.06, at.pos.z);
            }
        }
        if (this.cars) {
            this.cars.forEach((car, i) => {
                car.visible = i < present;
            });
        }
        return lit;
    }

    _loop() {
        this.frame = requestAnimationFrame(this._loop);
        const dt = Math.min(this.clock.getDelta(), 0.1);
        const elapsed = this.clock.elapsedTime;
        for (const cb of this.tickCallbacks) {
            cb(dt);
        }
        const r = this.rig;
        if (this.autoOrbit) {
            r.want.theta += dt * 0.06;
        }
        const k = 1 - Math.pow(0.002, dt);
        r.target.lerp(r.want.target, k);
        r.radius += (r.want.radius - r.radius) * k;
        r.theta += (r.want.theta - r.theta) * k;
        r.phi += (r.want.phi - r.phi) * k;
        this.camera.position.set(
            r.target.x + r.radius * Math.sin(r.phi) * Math.sin(r.theta),
            r.target.y + r.radius * Math.cos(r.phi),
            r.target.z + r.radius * Math.sin(r.phi) * Math.cos(r.theta)
        );
        this.camera.lookAt(r.target);
        this._scaleBillboards();
        if (this.data) {
            this._lighting(this.editing ? 12 : this.time, this._updatePeople(elapsed));
            const pulse = 1 + Math.sin(elapsed * 5) * 0.18;
            for (const view of this.roomViews.values()) {
                for (const bed of view.beds) {
                    if (bed.pin.visible) {
                        bed.pin.scale.setScalar(pulse);
                    }
                    if (bed.pill.visible) {
                        bed.pill.rotation.y = elapsed * 1.5;
                    }
                }
            }
        }
        this.renderer.render(this.scene, this.camera);
    }

    _dispose(root) {
        if (!root) {
            return;
        }
        this.scene.remove(root);
        root.traverse((o) => {
            o.geometry?.dispose();
            if (o.material) {
                (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
                    m.map?.dispose();
                    m.dispose();
                });
            }
        });
    }

    dispose() {
        cancelAnimationFrame(this.frame);
        this.resizeObserver.disconnect();
        this._dispose(this.root);
        this.renderer.dispose();
        this.renderer.domElement.remove();
    }
}
