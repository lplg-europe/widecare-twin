/** @odoo-module **/
/* global THREE */

/**
 * The people and their carts: low-poly figures that walk (legs and arms
 * swing), stand at a bedside with their hands forward, and push a medicine
 * or housekeeping cart.
 */

const SKIN = ["#e8c4a6", "#c99a7a", "#8d5b3e", "#f1d3bc"];
const HAIR = ["#2b2118", "#6b4a2b", "#b88a4a", "#d9d4cc", "#1b1b1b"];

function hash(text) {
    let h = 0;
    for (const ch of String(text)) {
        h = (h * 31 + ch.charCodeAt(0)) | 0;
    }
    return Math.abs(h);
}

function shade(hex, k) {
    const c = new THREE.Color(hex);
    c.multiplyScalar(k);
    return c;
}

export function labelSprite(text, height, { bg = "#ffffff", fg = "#1b2733", border = "#dbe6fb",
    font = "600 44px 'Space Grotesk', 'Segoe UI', Arial, sans-serif", pad = 24, radius = 26,
    spacing = 5, dashed = false } = {}) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.font = font;
    const letters = [...text];
    const width = Math.max(1, letters.reduce((w, ch) => w + ctx.measureText(ch).width + spacing, 0) - spacing);
    canvas.width = Math.ceil(width + pad * 2);
    canvas.height = 84;
    ctx.font = font;
    if (bg) {
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.roundRect(3, 3, canvas.width - 6, canvas.height - 6, radius);
        ctx.fill();
        if (border) {
            ctx.strokeStyle = border;
            ctx.lineWidth = 4;
            if (dashed) {
                ctx.setLineDash([10, 8]);
            }
            ctx.stroke();
        }
    }
    ctx.fillStyle = fg;
    ctx.textBaseline = "middle";
    let x = pad;
    for (const ch of letters) {
        ctx.fillText(ch, x, canvas.height / 2 + 2);
        x += ctx.measureText(ch).width + spacing;
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
    sprite.scale.set(height * (canvas.width / canvas.height), height, 1);
    sprite.renderOrder = 10;
    return sprite;
}

export function initials(name) {
    return (name || "?").split(/\s+/).filter(Boolean).map((p) => p[0]).join("").slice(0, 3).toUpperCase() || "?";
}

/** A standing figure; its origin is between the feet. */
export function makeFigure(color, { seed = "", ghost = false, tag = "" } = {}) {
    const h = hash(seed);
    const opacity = ghost ? 0.32 : 1;
    const mat = (c) => new THREE.MeshStandardMaterial({
        color: c, roughness: 0.75, transparent: ghost, opacity, depthWrite: !ghost,
    });
    const scrubs = mat(color);
    const trousers = mat(shade(color, 0.72));
    const skin = mat(SKIN[h % SKIN.length]);
    const hair = mat(HAIR[(h >> 3) % HAIR.length]);
    const shoes = mat("#f4f8ff");

    const group = new THREE.Group();
    const limb = (w, len, d, material) => {
        const geo = new THREE.BoxGeometry(w, len, d);
        geo.translate(0, -len / 2, 0); // pivot at the top
        const mesh = new THREE.Mesh(geo, material);
        mesh.castShadow = !ghost;
        return mesh;
    };
    const legL = limb(0.15, 0.78, 0.17, trousers);
    const legR = limb(0.15, 0.78, 0.17, trousers);
    legL.position.set(-0.1, 0.82, 0);
    legR.position.set(0.1, 0.82, 0);
    for (const leg of [legL, legR]) {
        const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 0.26), shoes);
        shoe.position.set(0, -0.76, 0.04);
        leg.add(shoe);
    }
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.21, 0.42, 4, 12), scrubs);
    torso.position.y = 1.14;
    torso.scale.set(1, 1, 0.75);
    torso.castShadow = !ghost;
    const armL = limb(0.1, 0.6, 0.11, scrubs);
    const armR = limb(0.1, 0.6, 0.11, scrubs);
    armL.position.set(-0.28, 1.38, 0);
    armR.position.set(0.28, 1.38, 0);
    for (const arm of [armL, armR]) {
        const hand = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), skin);
        hand.position.y = -0.62;
        arm.add(hand);
    }
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), skin);
    head.position.y = 1.64;
    head.castShadow = !ghost;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.155, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), hair);
    cap.position.y = 1.655;
    cap.rotation.x = -0.25;
    group.add(legL, legR, torso, armL, armR, head, cap);

    let label = null;
    if (tag) {
        label = labelSprite(tag, 0.5, ghost
            ? { bg: "#ffffff", fg: "#4a5568", border: "#9aa4b2", dashed: true, spacing: 3 }
            : { bg: color, fg: "#ffffff", border: null, spacing: 3 });
        label.position.y = 2.2;
        group.add(label);
    }
    const pickables = [torso, head, legL, legR];
    return { group, legL, legR, armL, armR, torso, label, pickables, phase: (h % 100) / 16 };
}

/** Swing the limbs: `walk` in [0, 1], `care` when at a bedside. */
export function poseFigure(fig, { walk = 0, care = false, elapsed = 0 }) {
    const swing = Math.sin(elapsed * 8 + fig.phase) * 0.55 * walk;
    fig.legL.rotation.x = swing;
    fig.legR.rotation.x = -swing;
    if (care) {
        const reach = -1.0 + Math.sin(elapsed * 2 + fig.phase) * 0.12;
        fig.armL.rotation.x = reach;
        fig.armR.rotation.x = reach - 0.15;
    } else {
        fig.armL.rotation.x = -swing * 0.8;
        fig.armR.rotation.x = swing * 0.8;
    }
    fig.torso.position.y = 1.14 + Math.abs(Math.sin(elapsed * 8 + fig.phase)) * 0.03 * walk;
}

/** A cart: medicines (white, blue drawers) or housekeeping (grey, buckets). */
export function makeCart(kind) {
    const group = new THREE.Group();
    const M = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.78, 0.45), M(kind === "dose" ? "#ffffff" : "#9aa4b2"));
    body.position.y = 0.55;
    body.castShadow = true;
    group.add(body);
    if (kind === "dose") {
        for (let i = 0; i < 3; i++) {
            const drawer = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.16, 0.02), M(i === 0 ? "#0f43ff" : "#4f8bff"));
            drawer.position.set(0, 0.36 + i * 0.22, 0.235);
            group.add(drawer);
        }
    } else {
        for (const [x, c] of [[-0.16, "#0e9f8f"], [0.16, "#f5a524"]]) {
            const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.2, 12), M(c));
            bucket.position.set(x, 1.04, 0);
            group.add(bucket);
        }
        const mop = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.1, 6), M("#4a5568"));
        mop.position.set(0.26, 1.2, -0.15);
        mop.rotation.z = 0.2;
        group.add(mop);
    }
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.04, 0.04), M("#1b2733"));
    handle.position.set(0, 1.0, -0.26);
    group.add(handle);
    for (const [x, z] of [[-0.25, -0.17], [0.25, -0.17], [-0.25, 0.17], [0.25, 0.17]]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.04, 10), M("#1b2733"));
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(x, 0.06, z);
        group.add(wheel);
    }
    group.visible = false;
    return group;
}

/** A parked car, its colour from a seed. */
export function makeCar(seed) {
    const palette = ["#ffffff", "#c7d4ec", "#1b2733", "#9aa4b2", "#0b1f4d", "#e5484d", "#4f8bff"];
    const color = palette[hash(seed) % palette.length];
    const group = new THREE.Group();
    const M = (c, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.4, ...extra });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.1), M(color, { metalness: 0.2 }));
    body.position.y = 0.55;
    body.castShadow = true;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.2), M("#2a3a55", { roughness: 0.15 }));
    cabin.position.set(0, 1.05, -0.2);
    cabin.castShadow = true;
    group.add(body, cabin);
    for (const [x, z] of [[-0.85, 1.3], [0.85, 1.3], [-0.85, -1.3], [0.85, -1.3]]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.25, 14), M("#1b1b1b"));
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(x, 0.34, z);
        group.add(wheel);
    }
    group.visible = false;
    return group;
}

export function makeTree(seed) {
    const h = hash(seed);
    const group = new THREE.Group();
    const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.2, 1.6, 7),
        new THREE.MeshStandardMaterial({ color: "#8a6d55", roughness: 0.9 })
    );
    trunk.position.y = 0.8;
    trunk.castShadow = true;
    const greens = ["#8fbf8a", "#7aae7c", "#a3c99a", "#6f9f73"];
    const crown = new THREE.Mesh(
        new THREE.IcosahedronGeometry(1.1 + (h % 5) * 0.15, 0),
        new THREE.MeshStandardMaterial({ color: greens[h % greens.length], roughness: 0.8, flatShading: true })
    );
    crown.position.y = 2.3 + (h % 3) * 0.2;
    crown.castShadow = true;
    group.add(trunk, crown);
    const s = 0.8 + (h % 7) * 0.08;
    group.scale.set(s, s, s);
    group.rotation.y = (h % 360) * (Math.PI / 180);
    return group;
}
