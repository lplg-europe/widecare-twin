/** @odoo-module **/
/* global THREE */

/**
 * The house in 3D: one wing per sector (a corridor with rooms on both
 * sides), a common building (reception, care room, lounge, restaurant,
 * kitchen…), the garden and the staff car park; the residents in their beds,
 * the staff walking their visits, the light of the hour.
 *
 * Pure three.js, no Odoo: the component hands it the day's data and the
 * minute to show, the scene draws it. Times are hours since local midnight.
 */

import {
    STATUS_COLORS, FAMILY_COLORS, FAMILY_HOME,
    careStatus, doseStatus, residentStatus, doseBadge, roomHousekeeping, planDay, sunTimes,
} from "./care_twin_sim";
import { labelSprite, makeFigure, poseFigure, makeCart, makeCar, makeTree, initials } from "./care_twin_people";

export { STATUS_COLORS, FAMILY_COLORS };

const ROOM_W = 4;       // along the corridor
const ROOM_D = 4.6;     // depth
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
};
const WALK_METRES_PER_HOUR = 1.1 * 3600;
const MIN_WALK = 1 / 240;
const GO_BACK_AFTER = 1 / 6;    // a wait longer than 10 minutes: back to the station
const PARKING_SPOTS = 24;
const SPOT = 2.8;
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
    constructor(container, { onSelect, onHover, onInteract, labels = {} } = {}) {
        this.container = container;
        this.onSelect = onSelect || (() => {});
        this.onHover = onHover || (() => {});
        this.onInteract = onInteract || (() => {});
        this.labels = labels;
        this.insets = { left: 0, right: 0, top: 0, bottom: 0 };
        this.overlay = "none";
        this.time = 8;
        this.selected = null;
        this.autoOrbit = false;
        this.roomViews = new Map();
        this.wingByKey = new Map();
        this.zones = new Map();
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
        this.figures.clear();
        this.pickables = [];
        this.billboards = [];
        this.sunTimes = data.sun || sunTimes(data.day);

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
        };

        this.residentsByRoom = this._groupBy(data.residents, "room_id");
        this.tasksByResident = this._groupBy(data.tasks, "resident_id");
        this.dosesByResident = this._groupBy(data.doses, "resident_id");
        this.jobsByRoom = this._groupBy(data.housekeeping, "room_id");
        this.fallsByResident = this._groupBy(data.events.filter((e) => e.kind === "fall"), "resident_id");

        this._layout();
        this._buildGround();
        this.wings.forEach((wing) => this._buildWing(wing));
        this._buildHub();
        this._buildOutside();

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
        this.overview = [...this.wings.map((w) => w.box), ...[...this.zones.values()].map((z) => z.box), this.parkingBox]
            .filter(Boolean);
        this._lastMinute = null;
        this._lastLight = null;
        this.setTime(this.time, true);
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

    _buildGround() {
        const s = this.site;
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), this.materials.ground);
        ground.rotation.x = -Math.PI / 2;
        ground.position.y = -0.02;
        ground.receiveShadow = true;
        this.root.add(ground);
        const lawn = new THREE.Mesh(new THREE.PlaneGeometry(s.maxX - s.minX + 30, s.maxZ - s.minZ + 30), this.materials.lawn);
        lawn.rotation.x = -Math.PI / 2;
        lawn.position.set((s.minX + s.maxX) / 2, -0.01, (s.minZ + s.maxZ) / 2);
        lawn.receiveShadow = true;
        this.root.add(lawn);
        // The main walkway, between the wings and the common building.
        this._path(s.minX + 2, this.mainZ, s.maxX - 2, this.mainZ, 2.2);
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
        this.root.add(strip);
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
        this._path(wing.exit.x, wing.exit.z, wing.walk.x, wing.walk.z);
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

    _buildRoom(group, batch, wing, room, cx, cz, side) {
        const m = this.materials;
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
        batch.wall(m, ROOM_W, WALL_T, cx, cz + back);
        batch.wall(m, WALL_T, ROOM_D, cx - ROOM_W / 2, cz);
        batch.wall(m, WALL_T, ROOM_D, cx + ROOM_W / 2, cz);
        const door = 1.3;
        const seg = (ROOM_W - door) / 2;
        batch.wall(m, seg, WALL_T, cx - ROOM_W / 2 + seg / 2, cz + front);
        batch.wall(m, seg, WALL_T, cx + ROOM_W / 2 - seg / 2, cz + front);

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

        g.updateMatrixWorld(true);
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

    _buildHub() {
        const m = this.materials;
        const labels = this.labels.zones || {};
        const group = new THREE.Group();
        this.root.add(group);
        const batch = new Batch();
        const z0 = this.hubZ;
        const north = z0 - ZONE_D / 2;
        const south = z0 + ZONE_D / 2;
        const tints = {
            reception: "#f7f9fd", office: "#f4f6fb", care_room: "#eef4ff", paramedical: "#f1efff",
            activity: "#fdf2f7", restaurant: "#fbf6ef", kitchen: "#f2f4f7", technical: "#eef1f4",
        };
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
            this.zones.set(key, {
                key,
                point: new THREE.Vector3(cx + px, SLAB, z0 + pz),
                lobby: new THREE.Vector3(cx, SLAB, z0),
                door: new THREE.Vector3(cx, SLAB, north),
                walk: new THREE.Vector3(cx, 0, this.mainZ),
                south: new THREE.Vector3(cx, 0, south + 1.5),
                box: new THREE.Box3(new THREE.Vector3(x0, 0, north), new THREE.Vector3(x0 + ZONE_W, 3, south)),
            });
            this._path(cx, north, cx, this.mainZ, 1.6);
        });
        batch.flush(group);
    }

    /** Furniture of a common room, on the floor of the building. */
    _furnish(batch, key, cx, cz) {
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
                for (const x of [-2.8, 2.8]) {
                    for (const z of [-2.2, 0.2, 2.6]) {
                        table(x, z);
                        for (const [dx, dz] of [[-0.85, 0], [0.85, 0], [0, -0.85], [0, 0.85]]) {
                            chair(x + dx, z + dz, m.wood);
                        }
                    }
                }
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
        const reception = this.zones.get("reception");
        const rx = reception.lobby.x;
        const pz = this.parkingZ;
        const x0 = rx + 2;
        const lotWidth = (PARKING_SPOTS / 2) * SPOT + 3;
        const lot = new THREE.Mesh(new THREE.PlaneGeometry(lotWidth, 14), m.asphalt);
        lot.rotation.x = -Math.PI / 2;
        lot.position.set(x0 - 1 + lotWidth / 2, 0.003, pz + 3);
        lot.receiveShadow = true;
        this.root.add(lot);
        this.parkingBox = new THREE.Box3(new THREE.Vector3(x0 - 1, 0, pz - 4), new THREE.Vector3(x0 - 1 + lotWidth, 1.5, pz + 10));
        this._path(rx, reception.south.z - 1.5, rx, pz + 3, 2);
        this.entrance = new THREE.Vector3(rx, 0, pz + 3);
        const batch = new Batch();
        this.cars = [];
        for (let i = 0; i < PARKING_SPOTS; i++) {
            const row = i % 2;
            const col = Math.floor(i / 2);
            const x = x0 + 1 + col * SPOT;
            const z = pz + (row ? 6.4 : -0.4);
            const car = makeCar(`car-${i}`);
            car.position.set(x, 0, z);
            car.rotation.y = row ? Math.PI : 0;
            this.root.add(car);
            this.cars.push(car);
            batch.box(m.white, 0.08, 0.01, 4.4, x - SPOT / 2, 0.006, z, false);
        }

        // Street lamps along the walkway: lit at night.
        const s = this.site;
        for (let x = s.minX + 6; x < s.maxX - 4; x += 13) {
            batch.add(m.dark, new THREE.CylinderGeometry(0.06, 0.08, 3.2, 8).translate(x, 1.6, this.mainZ + 1.7));
            batch.add(m.bulb, new THREE.SphereGeometry(0.22, 12, 8).translate(x, 3.3, this.mainZ + 1.7), false);
        }

        // Trees around the site, never on a building, a path or the car park.
        const blocked = [
            ...this.wings.map((w) => w.box),
            new THREE.Box3(
                new THREE.Vector3(this.hubX - 2, 0, this.hubZ - ZONE_D / 2 - 4),
                new THREE.Vector3(this.hubX + ZONE_W * ZONES.length + 2, 3, this.hubZ + ZONE_D / 2 + 2)
            ),
            new THREE.Box3(new THREE.Vector3(rx - 2, 0, pz - 4), new THREE.Vector3(rx + lotWidth + 4, 3, pz + 10)),
            new THREE.Box3(new THREE.Vector3(rx - 2, 0, this.hubZ), new THREE.Vector3(rx + 2, 3, pz + 4)),
            new THREE.Box3(new THREE.Vector3(s.minX - 50, 0, this.mainZ - 2), new THREE.Vector3(s.maxX + 50, 3, this.mainZ + 2.5)),
        ];
        let placed = 0;
        for (let i = 0; i < 320 && placed < 80; i++) {
            const h = hash(`tree-${i}`);
            const x = s.minX - 16 + ((h % 1000) / 1000) * (s.maxX - s.minX + 32);
            const z = s.minZ - 16 + (((h >> 10) % 1000) / 1000) * (s.maxZ - s.minZ + 32);
            const p = new THREE.Vector3(x, 1, z);
            if (blocked.some((b) => b.clone().expandByScalar(4.5).containsPoint(p))) { // never hiding a room
                continue;
            }
            if (this.wings.some((w) => Math.abs(x - w.exit.x) < 2.5 && z > w.exit.z - 2 && z < this.mainZ + 1)) {
                continue;
            }
            const tree = makeTree(`tree-${i}`);
            tree.position.set(x, 0, z);
            batch.bake(tree);
            placed++;
        }
        batch.flush(this.root);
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

    /** Points from an anchor out to the main walkway. */
    _chainUp(a) {
        if (a.room) {
            const v = this.roomViews.get(a.room);
            const w = v && this.wingByKey.get(v.wingKey);
            return w ? [this._anchorPoint(a), v.door, v.corridor, w.hubCorridor, w.edge, w.exit, w.walk] : [this._anchorPoint(a)];
        }
        if (a.wing) {
            const w = this.wingByKey.get(a.wing);
            return w ? [this._anchorPoint(a), w.hubCorridor, w.edge, w.exit, w.walk] : [this._anchorPoint(a)];
        }
        if (a.zone) {
            const z = this.zones.get(a.zone);
            return [this._anchorPoint(a), z.door, z.walk];
        }
        const r = this.zones.get("reception");
        return [this.entrance, r.south, r.lobby, r.door, r.walk];
    }

    _route(a, b) {
        if (a.room && a.room === b.room) {
            return [this._anchorPoint(a), this._anchorPoint(b)];
        }
        const wingOf = (x) => (x.room ? this.roomViews.get(x.room)?.wingKey : x.wing);
        const wingA = wingOf(a);
        if (wingA && wingA === wingOf(b)) {
            const inner = (x) => {
                if (x.room) {
                    const v = this.roomViews.get(x.room);
                    return [this._anchorPoint(x), v.door, v.corridor];
                }
                return [this._anchorPoint(x), this.wingByKey.get(x.wing).hubCorridor];
            };
            return [...inner(a), ...inner(b).reverse()];
        }
        if (a.zone && a.zone === b.zone) {
            return [this._anchorPoint(a), this._anchorPoint(b)];
        }
        const r = this.zones.get("reception");
        if (a.entrance && b.zone === "reception") {
            return [this.entrance, r.south, r.lobby, this._anchorPoint(b)];
        }
        if (b.entrance && a.zone === "reception") {
            return [this._anchorPoint(a), r.lobby, r.south, this.entrance];
        }
        return [...this._chainUp(a), ...this._chainUp(b).reverse()];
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
            return { zone: home };
        }
        if (person.sectorId && this.wingByKey.has(`sector-${person.sectorId}`)) {
            return { wing: `sector-${person.sectorId}` };
        }
        if (person.homeWing && this.wingByKey.has(person.homeWing)) {
            return { wing: person.homeWing };
        }
        return this.wings.length ? { wing: this.wings[index % this.wings.length].key } : { zone: "care_room" };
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
            return { pos, dir, walking: true, cart: leg.kind, to: leg.to };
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
        }
        this._refreshRooms();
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
        const wing = this.wingByKey.get(sectorId ? `sector-${sectorId}` : "sector-none");
        if (wing) {
            this.rig.follow = null;
            const { target, radius } = this._frame([wing.box], -0.35, 0.75, 0.86);
            this._aim(target, Math.max(18, radius), -0.35, 0.75);
        }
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
            this._aim(view.center, 16, this.rig.want.theta, 0.7);
        }
    }

    focusPerson(personId) {
        if (this.figures.has(personId)) {
            this.rig.follow = personId;
            this.rig.want.radius = Math.min(this.rig.want.radius, 18);
            this.rig.want.phi = 0.72;
        }
    }

    /** Where to aim, and from how far, so `boxes` fill the area the panels leave free. */
    _frame(boxes, theta, phi, margin = 0.92) {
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
        const target = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3()).setY(0);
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
        const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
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
            target.add(to.sub(from)).setY(0);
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
            drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false, pan: e.button === 2 || e.shiftKey };
            el.setPointerCapture(e.pointerId);
        });
        el.addEventListener("pointermove", (e) => {
            if (drag && e.buttons === 0) {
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
            drag.x = e.clientX;
            drag.y = e.clientY;
            const w = this.rig.want;
            if (drag.pan) {
                this.rig.follow = null;
                const k = w.radius / 900;
                const right = new THREE.Vector3(Math.cos(w.theta), 0, -Math.sin(w.theta));
                const forward = new THREE.Vector3(Math.sin(w.theta), 0, Math.cos(w.theta));
                w.target.addScaledVector(right, -dx * k).addScaledVector(forward, -dy * k);
            } else {
                w.theta -= dx * 0.005;
                w.phi = Math.min(1.45, Math.max(0.2, w.phi - dy * 0.004));
            }
        });
        el.addEventListener("pointerup", (e) => {
            if (drag && !drag.moved && drag.button === 0) {
                this.onSelect(this._pick(e));
            }
            drag = null;
        });
        el.addEventListener("pointercancel", () => {
            drag = null;
        });
        el.addEventListener("pointerleave", () => this.onHover(null));
        el.addEventListener("wheel", (e) => {
            e.preventDefault();
            this.onInteract();
            const w = this.rig.want;
            w.radius = Math.min(600, Math.max(7, w.radius * (1 + Math.sign(e.deltaY) * 0.12)));
        }, { passive: false });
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
        let present = 0;
        for (const entry of this.figures.values()) {
            const { fig, carts, ring, person } = entry;
            const at = this._personAt(entry, t);
            fig.group.visible = Boolean(at);
            ring.visible = false;
            for (const cart of Object.values(carts)) {
                cart.visible = false;
            }
            if (!at) {
                continue;
            }
            if (!person.open) {
                present++;
            }
            fig.group.position.copy(at.pos);
            if (at.dir && at.dir.lengthSq() > 1e-6) {
                const target = Math.atan2(at.dir.x, at.dir.z);
                const delta = target - fig.group.rotation.y;
                fig.group.rotation.y += Math.atan2(Math.sin(delta), Math.cos(delta)) * 0.35;
            }
            poseFigure(fig, { walk: at.walking ? 1 : 0, care: Boolean(at.visit && at.visit.kind !== "clean"), elapsed });
            if (at.visit) {
                lit.add(at.visit.roomId);
            }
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
            if (this.selected && this.selected.kind === "person" && this.selected.id === person.id) {
                ring.visible = true;
                ring.position.set(at.pos.x, at.pos.y + 0.06, at.pos.z);
                if (this.rig.follow === person.id) {
                    this.rig.want.target.set(at.pos.x, 0, at.pos.z);
                }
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
            this._lighting(this.time, this._updatePeople(elapsed));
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
