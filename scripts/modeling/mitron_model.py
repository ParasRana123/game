import math
import numpy as np
from .human_mesh import (
    MeshPart,
    _oval_ring,
    compute_smooth_normals,
    make_loft_tube,
    make_uv_sphere,
)


def _quad_box(
    cx: float,
    cy: float,
    cz: float,
    hx: float,
    hy: float,
    hz: float,
    bone_idx: int,
    rot_x: float = 0.0,
    rot_y: float = 0.0,
    rot_z: float = 0.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    corners = np.array(
        [
            [-hx, -hy, -hz],
            [hx, -hy, -hz],
            [hx, hy, -hz],
            [-hx, hy, -hz],
            [-hx, -hy, hz],
            [hx, -hy, hz],
            [hx, hy, hz],
            [-hx, hy, hz],
        ],
        dtype=np.float32,
    )
    if abs(rot_x) > 1e-4:
        c, s = math.cos(rot_x), math.sin(rot_x)
        y, z = corners[:, 1] * c - corners[:, 2] * s, corners[:, 1] * s + corners[:, 2] * c
        corners[:, 1], corners[:, 2] = y, z
    if abs(rot_y) > 1e-4:
        c, s = math.cos(rot_y), math.sin(rot_y)
        x, z = corners[:, 0] * c + corners[:, 2] * s, -corners[:, 0] * s + corners[:, 2] * c
        corners[:, 0], corners[:, 2] = x, z
    if abs(rot_z) > 1e-4:
        c, s = math.cos(rot_z), math.sin(rot_z)
        x, y = corners[:, 0] * c - corners[:, 1] * s, corners[:, 0] * s + corners[:, 1] * c
        corners[:, 0], corners[:, 1] = x, y

    corners += np.array([cx, cy, cz], dtype=np.float32)

    faces = [
        (4, 5, 6, 7),
        (1, 0, 3, 2),
        (0, 4, 7, 3),
        (5, 1, 2, 6),
        (3, 7, 6, 2),
        (0, 1, 5, 4),
    ]
    verts, uvs, tris = [], [], []
    for a, b, c, d in faces:
        base = len(verts)
        verts.extend([corners[a], corners[b], corners[c], corners[d]])
        uvs.extend([[0, 0], [1, 0], [1, 1], [0, 1]])
        tris.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    pos = np.array(verts, dtype=np.float32)
    n = len(pos)
    return (
        pos,
        np.array(uvs, dtype=np.float32),
        np.tile(np.array([bone_idx, 0, 0, 0], dtype=np.uint8), (n, 1)),
        np.tile(np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32), (n, 1)),
        np.array(tris, dtype=np.uint32),
    )


def _smoothstep(e0: float, e1: float, x):
    t = np.clip((np.asarray(x, dtype=np.float64) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


HEAD_RX, HEAD_RY, HEAD_RZ = 0.094, 0.112, 0.099


def mitron_head_point(u, v, cy: float) -> np.ndarray:
    """
    Parametric sculpted skull + face surface (v in [0, 0.80]; u = 0.5 faces +Z).
    Shared by the skin mesh and by the hair / beard / eyebrow shells so they sit
    flush on the face instead of floating as separate blobs.
    """
    u = np.asarray(u, dtype=np.float64)
    v = np.asarray(v, dtype=np.float64)
    theta = (u - 0.5) * 2.0 * math.pi
    phi = (v / 0.80) * (math.pi * 0.85)
    sin_p, cos_p = np.sin(phi), np.cos(phi)
    sin_t, cos_t = np.sin(theta), np.cos(theta)

    # Broad high forehead, full cheeks, rounded (not pointed) jaw
    w_scale = (0.96 + 0.04 * _smoothstep(0.10, 0.30, v)) * (1.0 - 0.20 * _smoothstep(0.54, 0.80, v))
    x = HEAD_RX * w_scale * sin_p * sin_t
    y = cy + HEAD_RY * cos_p
    z = HEAD_RZ * sin_p * cos_t
    x = x * (1.0 - 0.05 * _smoothstep(0.60, 0.85, np.abs(sin_t)) * (1.0 - _smoothstep(0.45, 0.56, v)))

    front = _smoothstep(0.0, 0.25, cos_t)
    g = lambda cu, su, cv, sv: np.exp(-((u - cu) / su) ** 2 - ((v - cv) / sv) ** 2)  # noqa: E731

    dz = np.zeros_like(u)
    dx = np.zeros_like(u)
    # Heavy brow ridge
    dz += g(0.50, 0.100, 0.388, 0.028) * 0.012
    # Deep-set eye sockets + heavy upper-lid folds
    dz -= (g(0.440, 0.024, 0.442, 0.023) + g(0.560, 0.024, 0.442, 0.023)) * 0.015
    dz += (g(0.440, 0.030, 0.420, 0.010) + g(0.560, 0.030, 0.420, 0.010)) * 0.005
    # Prominent straight nose with a broad, rounded tip and wide nostril wings
    dz += np.exp(-((u - 0.50) / 0.020) ** 2) * np.exp(-((v - 0.485) / 0.062) ** 2) * 0.018
    dz += g(0.50, 0.028, 0.546, 0.026) * 0.024
    ala = g(0.469, 0.016, 0.556, 0.017) + g(0.531, 0.016, 0.556, 0.017)
    dz += ala * 0.012
    dx += (g(0.531, 0.016, 0.556, 0.017) - g(0.469, 0.016, 0.556, 0.017)) * -0.004
    # Full cheekbones
    cl, cr = g(0.400, 0.040, 0.530, 0.040), g(0.600, 0.040, 0.530, 0.040)
    dz += (cl + cr) * 0.012
    dx += (cr - cl) * 0.007
    # Lips (mostly framed by the moustache) and a rounded chin
    dz += g(0.50, 0.035, 0.648, 0.012) * 0.011 + g(0.50, 0.031, 0.682, 0.013) * 0.012
    dz -= g(0.50, 0.034, 0.665, 0.005) * 0.006
    dz += g(0.50, 0.040, 0.760, 0.030) * 0.012

    x = x + dx * front
    z = z + dz * front
    return np.stack([x, y, z], axis=-1)


def _head_normals(u, v, cy: float) -> np.ndarray:
    e = 1e-4
    pu = mitron_head_point(u + e, v, cy) - mitron_head_point(u - e, v, cy)
    pv = mitron_head_point(u, np.clip(v + e, 0, 0.8), cy) - mitron_head_point(u, np.clip(v - e, 0, 0.8), cy)
    n = np.cross(pu, pv)
    p = mitron_head_point(u, v, cy)
    radial = p - np.array([0.0, cy, 0.0])
    ln = np.linalg.norm(n, axis=-1, keepdims=True)
    n = np.where(ln > 1e-12, n / np.maximum(ln, 1e-12), radial)
    n = n * np.sign(np.sum(n * radial, axis=-1, keepdims=True) + 1e-12)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def _interp_deg(theta_deg, table_deg: list[float], table_v: list[float]):
    return np.interp(theta_deg, table_deg, table_v)


# Hairline (v as a function of |theta| in degrees): high receded forehead, deep temple
# recession, close-cropped sides meeting the sideburns, and a full back down to the nape.
_HAIRLINE_DEG = [0, 25, 45, 62, 76, 88, 100, 125, 150, 180]
_HAIRLINE_V = [0.236, 0.232, 0.212, 0.262, 0.34, 0.40, 0.44, 0.56, 0.63, 0.65]


def mitron_hair_mask(u, v):
    td = np.abs((np.asarray(u) - 0.5) * 360.0)
    vh = _interp_deg(td, _HAIRLINE_DEG, _HAIRLINE_V)
    return 1.0 - _smoothstep(vh - 0.03, vh, v)


# Upper edge of the trimmed beard: moustache above the lip, diagonal cheek line up to the sideburns.
_BEARD_DEG = [0, 15, 25, 40, 60, 75, 88]
_BEARD_V = [0.578, 0.582, 0.592, 0.560, 0.50, 0.445, 0.40]


def mitron_beard_mask(u, v):
    u = np.asarray(u)
    v = np.asarray(v)
    td = np.abs((u - 0.5) * 360.0)
    vb = _interp_deg(np.minimum(td, 88.0), _BEARD_DEG, _BEARD_V)
    m = _smoothstep(vb, vb + 0.022, v)
    m = m * (1.0 - _smoothstep(84.0, 93.0, td))
    m = m * (1.0 - _smoothstep(0.785, 0.800, v))
    mouth = ((u - 0.5) / 0.036) ** 2 + ((v - 0.674) / 0.022) ** 2
    m = m * _smoothstep(0.70, 1.0, mouth)
    return m


def _head_shell(
    name: str,
    material: str,
    cy: float,
    u_range: tuple[float, float, int],
    v_range: tuple[float, float, int],
    thickness_fn,
    uv_scale: tuple[float, float] = (1.0, 1.0),
) -> MeshPart:
    us = np.linspace(*u_range)
    vs = np.linspace(*v_range)
    U, V = np.meshgrid(us, vs)
    P = mitron_head_point(U, V, cy)
    N = _head_normals(U, V, cy)
    T = thickness_fn(U, V)
    Q = (P + N * T[..., None]).reshape(-1, 3)
    Tf = T.reshape(-1)
    rows, cols = U.shape
    tris = []
    for r in range(rows - 1):
        for c in range(cols - 1):
            i0 = r * cols + c
            i1 = i0 + 1
            i2 = i0 + cols
            i3 = i2 + 1
            if max(Tf[i0], Tf[i1], Tf[i2], Tf[i3]) <= 0.0:
                continue  # fully buried under the skin: skip
            tris.append([i0, i2, i1])
            tris.append([i1, i2, i3])
    idx = np.array(tris, dtype=np.uint32).reshape(-1)
    used = np.unique(idx)
    remap = np.full(len(Q), -1, dtype=np.int64)
    remap[used] = np.arange(len(used))
    pos = Q[used].astype(np.float32)
    idx = remap[idx].astype(np.uint32)
    Vf = V.reshape(-1)[used]
    uv = np.stack([U.reshape(-1)[used] * uv_scale[0], Vf * uv_scale[1]], axis=1).astype(np.float32)
    w_neck = np.clip((Vf - 0.70) / 0.10, 0.0, 1.0) * 0.35  # identical skinning to the face skin
    joints = np.tile(np.array([4, 3, 0, 0], dtype=np.uint8), (len(pos), 1))
    weights = np.stack([1.0 - w_neck, w_neck, np.zeros_like(w_neck), np.zeros_like(w_neck)], axis=1).astype(np.float32)
    part = MeshPart(name, material, pos, compute_smooth_normals(pos, idx), uv, joints, weights, idx)
    return _orient(part, ref=(0.0, cy, 0.0))


def _orient(part: MeshPart, ref: tuple[float, float, float] | None = None) -> MeshPart:
    """Flip triangle winding if the part's normals point inward (relative to ref / its centroid)."""
    c = np.mean(part.positions, axis=0) if ref is None else np.array(ref, dtype=np.float32)
    score = float(np.sum(np.sum(part.normals * (part.positions - c), axis=1)))
    if score < 0.0:
        part.indices = part.indices.reshape(-1, 3)[:, [0, 2, 1]].reshape(-1).astype(np.uint32)
        part.normals = compute_smooth_normals(part.positions, part.indices)
    return part


def _partial_sphere(
    center: tuple[float, float, float],
    r: float,
    phi0: float,
    phi1: float,
    bone_idx: int,
    n_lon: int = 18,
    n_lat: int = 6,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    cx, cy, cz = center
    verts, uvs = [], []
    for la in range(n_lat + 1):
        phi = phi0 + (phi1 - phi0) * la / n_lat
        for lo in range(n_lon + 1):
            th = 2.0 * math.pi * lo / n_lon - math.pi
            verts.append([cx + r * math.sin(phi) * math.sin(th), cy + r * math.cos(phi), cz + r * math.sin(phi) * math.cos(th)])
            uvs.append([lo / n_lon, la / n_lat])
    stride = n_lon + 1
    tris = []
    for la in range(n_lat):
        for lo in range(n_lon):
            i0 = la * stride + lo
            tris += [i0, i0 + stride, i0 + 1, i0 + 1, i0 + stride, i0 + stride + 1]
    n = len(verts)
    return (
        np.array(verts, dtype=np.float32),
        np.array(uvs, dtype=np.float32),
        np.tile(np.array([bone_idx, 0, 0, 0], dtype=np.uint8), (n, 1)),
        np.tile(np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32), (n, 1)),
        np.array(tris, dtype=np.uint32),
    )


def _segment_box(p0, p1, half_w: float, half_h: float, bone_idx: int):
    """Thin box running from p0 to p1 (in the XZ plane), e.g. a spectacle temple arm."""
    p0 = np.array(p0, dtype=np.float64)
    p1 = np.array(p1, dtype=np.float64)
    mid = (p0 + p1) * 0.5
    d = p1 - p0
    length = float(np.linalg.norm(d))
    rot_y = math.atan2(d[0], d[2])
    return _quad_box(mid[0], mid[1], mid[2], half_w, half_h, length * 0.5, bone_idx, rot_y=rot_y)


def build_mitron_head_and_face(head_center_y: float = 1.60) -> list[MeshPart]:
    """
    Sculpted head modelled on the real-life likeness: high receding forehead with white hair
    combed back, heavy brow and hooded eyes, a prominent broad-tipped nose, full cheeks,
    a neatly trimmed white beard and moustache that hug the jaw, larger ears, and slim
    rimless rectangular spectacles resting on the nose bridge.
    """
    parts: list[MeshPart] = []
    cy = head_center_y
    n_lon, n_lat = 72, 56

    verts, uvs, joints, weights = [], [], [], []
    for lat in range(n_lat + 1):
        v = lat / n_lat
        for lon in range(n_lon + 1):
            u = lon / n_lon
            if v <= 0.80:
                x, y, z = mitron_head_point(u, v, cy)
                w_neck = max(0.0, (v - 0.70) / 0.10) * 0.35
                j0, j1, w1 = 4, 3, w_neck
            else:
                # Short, thick neck seating into the collar
                theta = (u - 0.5) * 2.0 * math.pi
                t_n = (v - 0.80) / 0.20
                x = (0.066 + t_n * 0.014) * math.sin(theta)
                y = (cy - HEAD_RY * 0.82) - t_n * 0.12
                z = -0.008 + (0.066 + t_n * 0.012) * math.cos(theta)
                j0, j1, w1 = 3, 2, t_n * 0.65
            verts.append([x, y, z])
            uvs.append([u, v])
            joints.append([j0, j1, 0, 0])
            weights.append([1.0 - w1, w1, 0.0, 0.0])

    stride = n_lon + 1
    tris = []
    for lat in range(n_lat):
        for lon in range(n_lon):
            i0 = lat * stride + lon
            tris += [i0, i0 + stride, i0 + 1, i0 + 1, i0 + stride, i0 + stride + 1]
    pos = np.array(verts, dtype=np.float32)
    idx = np.array(tris, dtype=np.uint32)
    parts.append(
        _orient(
            MeshPart(
                "MitronHeadAndNeck", "skin", pos, compute_smooth_normals(pos, idx),
                np.array(uvs, dtype=np.float32), np.array(joints, dtype=np.uint8),
                np.array(weights, dtype=np.float32), idx,
            ),
            ref=(0.0, cy - 0.05, 0.0),
        )
    )

    # Larger, slightly flared ears
    for side in (-1.0, 1.0):
        ep, euv, ej, ew, ei = make_uv_sphere((side * 0.097, cy - 0.004, -0.008), (0.013, 0.032, 0.021), 4, 16, 12)
        parts.append(_orient(MeshPart("MitronEar", "body_skin", ep, compute_smooth_normals(ep, ei), euv, ej, ew, ei)))

    # Eyeballs + heavy hooded upper lids and soft lower lids (narrow, almond-shaped aperture)
    for side in (-1.0, 1.0):
        ec = (side * 0.032, cy + 0.016, 0.072)
        ey_p, ey_uv, ey_j, ey_w, ey_i = make_uv_sphere(ec, (0.0135,) * 3, 4, 16, 12, face_forward_z=True)
        parts.append(_orient(MeshPart("MitronEye", "eye", ey_p, compute_smooth_normals(ey_p, ey_i), ey_uv, ey_j, ey_w, ey_i)))
        for nm, p0, p1 in (("MitronUpperLid", 0.0, math.pi * 0.45), ("MitronLowerLid", math.pi * 0.69, math.pi)):
            lp, luv, lj, lw, li = _partial_sphere(ec, 0.0147, p0, p1, 4)
            parts.append(_orient(MeshPart(nm, "body_skin", lp, compute_smooth_normals(lp, li), luv, lj, lw, li), ref=ec))

    # Full head of white hair, combed back off a high receding forehead
    def hair_thickness(U, V):
        back = _smoothstep(0.0, -0.6, np.cos((U - 0.5) * 2.0 * math.pi))
        t = 0.0055 + 0.0075 * np.exp(-((V - 0.10) / 0.16) ** 2) + 0.003 * back
        m = mitron_hair_mask(U, V)
        return -0.0025 + m * (t + 0.0025)

    parts.append(_head_shell("MitronHair", "hair", cy, (0.0, 1.0, 97), (0.0, 0.68, 52), hair_thickness, uv_scale=(3.0, 1.0)))

    # Neatly trimmed full beard + moustache hugging cheeks, jaw and chin
    def beard_thickness(U, V):
        t = (
            0.0055
            + 0.0060 * np.exp(-((U - 0.5) / 0.17) ** 2 - ((V - 0.75) / 0.07) ** 2)
            + 0.0032 * np.exp(-((V - 0.70) / 0.08) ** 2)
            + 0.0030 * np.exp(-((U - 0.5) / 0.04) ** 2 - ((V - 0.625) / 0.015) ** 2)
        )
        return -0.0025 + mitron_beard_mask(U, V) * (t + 0.0025)

    parts.append(_head_shell("MitronBeard", "hair", cy, (0.22, 0.78, 113), (0.37, 0.80, 64), beard_thickness, uv_scale=(3.0, 1.5)))

    # Thick grey-white eyebrows following the brow ridge, tapering at the outer ends
    def brow_thickness(U, V):
        out = np.zeros_like(U)
        for side in (-1.0, 1.0):
            t = np.clip((side * (U - 0.5) - 0.018) / 0.080, 0.0, 1.0)
            vc = 0.393 - 0.008 * np.sin(math.pi * t * 0.8) + 0.010 * t * t
            hw = 0.0105 * (1.0 - 0.55 * t)
            d = np.abs(V - vc) / hw
            m = (1.0 - _smoothstep(0.6, 1.0, d)) * _smoothstep(0.012, 0.022, side * (U - 0.5))
            m = m * (1.0 - _smoothstep(0.092, 0.102, side * (U - 0.5)))
            out = np.maximum(out, m * (side * (U - 0.5) > 0))
        return -0.0015 + out * (0.0045 + 0.0015)

    parts.append(_head_shell("MitronEyebrows", "brow", cy, (0.38, 0.62, 97), (0.36, 0.42, 24), brow_thickness, uv_scale=(6.0, 1.0)))

    # Slim rimless rectangular spectacles resting on the nose bridge
    bridge_z = float(mitron_head_point(0.5, 0.445, cy)[2]) + 0.004
    gy = cy + 0.016
    br_p, br_uv, br_j, br_w, br_i = _quad_box(0.0, gy + 0.004, bridge_z, 0.009, 0.0018, 0.0020, 4)
    parts.append(MeshPart("MitronGlassBridge", "metal", br_p, compute_smooth_normals(br_p, br_i), br_uv, br_j, br_w, br_i))
    for side in (-1.0, 1.0):
        lens_z = bridge_z - 0.006
        lp, luv, lj, lw, li = _quad_box(side * 0.031, gy, lens_z, 0.020, 0.0125, 0.0015, 4, rot_y=-side * 0.10)
        parts.append(MeshPart("MitronGlassLens", "glass_lens", lp, compute_smooth_normals(lp, li), luv, lj, lw, li))
        # Thin top bar (semi-rimless brow line)
        tb_p, tb_uv, tb_j, tb_w, tb_i = _quad_box(side * 0.031, gy + 0.0125, lens_z + 0.001, 0.020, 0.0012, 0.0016, 4, rot_y=-side * 0.10)
        parts.append(MeshPart("MitronGlassTopBar", "metal", tb_p, compute_smooth_normals(tb_p, tb_i), tb_uv, tb_j, tb_w, tb_i))
        hinge = (side * 0.053, gy + 0.004, lens_z - 0.004)
        ear = (side * 0.099, gy - 0.004, -0.006)
        tp_, tuv, tj, tw, ti = _segment_box(hinge, ear, 0.0016, 0.0018, 4)
        parts.append(MeshPart("MitronGlassTemple", "metal", tp_, compute_smooth_normals(tp_, ti), tuv, tj, tw, ti))

    return parts


def _body_ring(cy: float, rx: float, rz_front: float, rz_back: float, n_seg: int = 28) -> np.ndarray:
    """Horizontal ring that is deeper in front (+Z) than behind, e.g. chest and belly."""
    pts = []
    for i in range(n_seg):
        a = 2.0 * math.pi * i / n_seg
        sa = math.sin(a)
        rz = rz_back + (rz_front - rz_back) * (0.5 + 0.5 * sa)
        pts.append([rx * math.cos(a), cy, rz * sa])
    return np.array(pts, dtype=np.float32)


def build_mitron_full_body_and_attire(build_width: float = 1.07) -> list[MeshPart]:
    """
    Mitron's body and outfit, proportioned on the real-life likeness:
    - Stocky build: broad chest, rounded belly, front deeper than back
    - Full-sleeve white kurta falling to the knee, with side slits so the legs move freely
    - Hip-length sleeveless Nehru jacket in beige khadi: bandhgala collar, front seam,
      five buttons, welt pockets, pen in the chest pocket and a small lapel pin
    - Articulated five-finger hands, white churidar and dark leather shoes
    """
    parts: list[MeshPart] = []
    bw = build_width

    # Torso profile: broad "56-inch" chest, rounded belly, deeper in front than behind.
    # (y, half-width, front depth, back depth, skin bones)
    torso_profile = [
        (0.86, 0.152, 0.120, 0.096, (0, 1, 0.00)),
        (0.95, 0.158, 0.130, 0.098, (0, 1, 0.25)),
        (1.05, 0.162, 0.150, 0.099, (1, 2, 0.10)),  # Belly
        (1.17, 0.168, 0.140, 0.101, (1, 2, 0.60)),
        (1.29, 0.184, 0.128, 0.106, (2, 3, 0.05)),  # Chest
        (1.39, 0.190, 0.114, 0.102, (2, 3, 0.20)),  # Shoulder line
        (1.445, 0.150, 0.090, 0.088, (2, 3, 0.30)),
        (1.49, 0.070, 0.068, 0.068, (3, 2, 0.30)),
    ]

    def torso_rings(profile, grow: float, n_seg: int):
        return [
            _body_ring(y, (rx + grow) * bw, (rf + grow) * bw, (rb + grow) * bw, n_seg)
            for y, rx, rf, rb, _ in profile
        ]

    # 1. White kurta torso (shows at the collar, shoulders and below the jacket)
    kp, kuv, kj, kw, ki = make_loft_tube(torso_rings(torso_profile, 0.0, 30), [b for *_, b in torso_profile], closed_caps=True)
    parts.append(MeshPart("MitronKurtaTorso", "kurta", kp, compute_smooth_normals(kp, ki), kuv, kj, kw, ki))

    # Knee-length kurta skirt with side slits: separate front and back panels that follow each thigh
    # Top ring stays tucked inside the jacket hem so the two never intersect
    skirt_profile = [(0.95, 0.148, 0.110), (0.84, 0.160, 0.116), (0.72, 0.172, 0.118), (0.61, 0.182, 0.114), (0.52, 0.188, 0.112)]
    for name, a0, a1 in (("KurtaFrontPanel", 0.05 * math.pi, 0.95 * math.pi), ("KurtaBackPanel", 1.05 * math.pi, 1.95 * math.pi)):
        n_seg = 20
        verts, uvs, joints, weights = [], [], [], []
        for r, (y, rx, rz) in enumerate(skirt_profile):
            drop = max(0.0, (0.90 - y) / 0.38)
            for s in range(n_seg + 1):
                a = a0 + (a1 - a0) * s / n_seg
                x = rx * bw * math.cos(a)
                z = rz * bw * math.sin(a) + (0.006 if a < math.pi else -0.004)
                verts.append([x, y, z])
                uvs.append([s / n_seg, r / (len(skirt_profile) - 1)])
                side = x / (rx * bw)
                w_th = min(0.85, abs(side) * drop * 0.9 + drop * 0.15)
                joints.append([0, 13 if x >= 0 else 16, 0, 0])
                weights.append([1.0 - w_th, w_th, 0.0, 0.0])
        stride = n_seg + 1
        tris = []
        for r in range(len(skirt_profile) - 1):
            for s in range(n_seg):
                i0 = r * stride + s
                tris += [i0, i0 + stride, i0 + 1, i0 + 1, i0 + stride, i0 + stride + 1]
        pp = np.array(verts, dtype=np.float32)
        pi = np.array(tris, dtype=np.uint32)
        part = MeshPart(name, "kurta", pp, compute_smooth_normals(pp, pi), np.array(uvs, dtype=np.float32),
                        np.array(joints, dtype=np.uint8), np.array(weights, dtype=np.float32), pi)
        parts.append(_orient(part, ref=(0.0, 0.72, 0.0)))

    # 2. Sleeveless Nehru ("Modi") jacket: hip length, follows the chest and belly
    jacket_profile = [(y, rx, rf, rb, b) for y, rx, rf, rb, b in torso_profile[:-1]]
    jacket_profile[0] = (0.84, 0.160, 0.128, 0.100, (0, 1, 0.05))  # Slight flare at the hem
    jacket_profile[-1] = (1.445, 0.150, 0.092, 0.090, (2, 3, 0.25))
    jk_rings = torso_rings(jacket_profile, 0.010, 32)
    jp, juv, jj, jw, ji = make_loft_tube(jk_rings, [b for *_, b in jacket_profile], closed_caps=False)
    parts.append(MeshPart("MitronNehruJacket", "jacket", jp, compute_smooth_normals(jp, ji), juv, jj, jw, ji))

    def jacket_front_z(x: float, y: float, lift: float = 0.0) -> float:
        ys = [p[0] for p in jacket_profile]
        rx = (float(np.interp(y, ys, [p[1] for p in jacket_profile])) + 0.010) * bw
        rf = (float(np.interp(y, ys, [p[2] for p in jacket_profile])) + 0.010) * bw
        return rf * math.sqrt(max(0.0, 1.0 - (x / rx) ** 2)) + lift

    # Bandhgala standing collar
    collar_rings = [
        _oval_ring(0.0, 1.430, 0.000, 0.090 * bw, 0.086 * bw, 24),
        _oval_ring(0.0, 1.478, -0.002, 0.079 * bw, 0.077 * bw, 24),
    ]
    cp, cuv, cj, cw, ci = make_loft_tube(collar_rings, [(2, 3, 0.45), (3, 2, 0.35)], closed_caps=False)
    parts.append(MeshPart("MitronJacketCollar", "jacket", cp, compute_smooth_normals(cp, ci), cuv, cj, cw, ci))

    def surface_strip(name: str, mat: str, x0: float, x1: float, y0: float, y1: float, lift: float, bone: int, nx: int = 6, ny: int = 24):
        verts, uvs = [], []
        for j in range(ny + 1):
            y = y0 + (y1 - y0) * j / ny
            for i in range(nx + 1):
                x = x0 + (x1 - x0) * i / nx
                verts.append([x, y, jacket_front_z(x, y, lift)])
                uvs.append([i / nx, j / ny])
        tris = []
        for j in range(ny):
            for i in range(nx):
                i0 = j * (nx + 1) + i
                tris += [i0, i0 + 1, i0 + nx + 1, i0 + 1, i0 + nx + 2, i0 + nx + 1]
        sp = np.array(verts, dtype=np.float32)
        si = np.array(tris, dtype=np.uint32)
        n = len(sp)
        part = MeshPart(name, mat, sp, compute_smooth_normals(sp, si), np.array(uvs, dtype=np.float32),
                        np.tile(np.array([bone, 0, 0, 0], dtype=np.uint8), (n, 1)),
                        np.tile(np.array([1.0, 0, 0, 0], dtype=np.float32), (n, 1)), si)
        return _orient(part, ref=(0.0, (y0 + y1) * 0.5, 0.0))

    # Front opening seam + 5 buttons
    parts.append(surface_strip("MitronJacketPlacket", "jacket_seam", -0.0035, 0.0035, 0.845, 1.43, 0.0012, 2, nx=2, ny=30))
    for by in (0.92, 1.03, 1.14, 1.25, 1.36):
        bz = jacket_front_z(0.0, by, 0.003)
        bp, buv, bj, bw2, bi = make_uv_sphere((0.0, by, bz), (0.0095, 0.0095, 0.0045), 2, 12, 10)
        parts.append(_orient(MeshPart("MitronJacketButton", "button", bp, compute_smooth_normals(bp, bi), buv, bj, bw2, bi)))

    # Welt pockets: left chest + two lower hip pockets
    parts.append(surface_strip("MitronChestPocket", "jacket_seam", 0.055, 0.118, 1.272, 1.282, 0.0015, 2, nx=8, ny=1))
    for side in (-1.0, 1.0):
        x0, x1 = sorted((side * 0.060, side * 0.128))
        parts.append(surface_strip("MitronHipPocket", "jacket_seam", x0, x1, 0.955, 0.965, 0.0015, 1, nx=8, ny=1))

    # Pen clipped in the chest pocket + small round lapel pin
    pen_z = jacket_front_z(0.068, 1.295, 0.004)
    pen_p, pen_uv, pen_j, pen_w, pen_i = _quad_box(0.068, 1.292, pen_z, 0.0035, 0.020, 0.0035, 2)
    parts.append(MeshPart("MitronPocketPen", "metal", pen_p, compute_smooth_normals(pen_p, pen_i), pen_uv, pen_j, pen_w, pen_i))
    pin_z = jacket_front_z(0.098, 1.335, 0.003)
    pin_p, pin_uv, pin_j, pin_w, pin_i = make_uv_sphere((0.098, 1.335, pin_z), (0.009, 0.009, 0.004), 2, 14, 10)
    parts.append(MeshPart("MitronPocketPin", "lapel_pin", pin_p, compute_smooth_normals(pin_p, pin_i), pin_uv, pin_j, pin_w, pin_i))

    # 3. Full-Sleeve White Kurta Arms (UpperArm + Forearm in crisp white cotton!) + Clean Hands
    for is_left in (True, False):
        sign = 1.0 if is_left else -1.0
        b_sh = 5 if is_left else 9
        b_ua = 6 if is_left else 10
        b_fa = 7 if is_left else 11
        b_ha = 8 if is_left else 12
        b_fn = 20 if is_left else 21

        sx = sign * 0.198 * bw
        # Rounded deltoid cap so the sleeve flows out of the shoulder instead of a flat slab top
        dp, duv, dj, dw, di = make_uv_sphere((sx * 0.96, 1.388, 0.0), (0.057 * bw, 0.042, 0.057 * bw), b_sh, 16, 12)
        dj[:, 1] = b_ua
        dw[:, 0], dw[:, 1] = 0.5, 0.5
        parts.append(MeshPart("MitronShoulderCap", "kurta", dp, compute_smooth_normals(dp, di), duv, dj, dw, di))
        sleeve_specs = [
            (sx * 0.85, 1.43, 0.056 * bw, 0.054 * bw, (b_sh, b_ua, 0.65)),
            (sx * 1.00, 1.38, 0.058 * bw, 0.056 * bw, (b_ua, b_sh, 0.15)),
            (sx * 1.05, 1.26, 0.052 * bw, 0.051 * bw, (b_ua, b_fa, 0.12)),
            (sx * 1.09, 1.15, 0.048 * bw, 0.047 * bw, (b_ua, b_fa, 0.55)),
            (sx * 1.12, 1.02, 0.045 * bw, 0.044 * bw, (b_fa, b_ua, 0.10)),
            (sx * 1.14, 0.91, 0.036 * bw, 0.034 * bw, (b_fa, b_ha, 0.45)),
        ]
        s_rings = [_oval_ring(x, y, 0.0, rx, rz, 18) for x, y, rx, rz, _ in sleeve_specs]
        s_bones = [b for _, _, _, _, b in sleeve_specs]
        sp, suv, sj, sw, si = make_loft_tube(s_rings, s_bones, closed_caps=True)
        parts.append(
            MeshPart(
                "LeftKurtaSleeve" if is_left else "RightKurtaSleeve",
                "kurta",
                sp,
                compute_smooth_normals(sp, si),
                suv,
                sj,
                sw,
                si,
            )
        )

        # Wrist & Palm (clean body_skin)
        palm_x = sx * 1.14
        palm_rings = [
            _oval_ring(palm_x, 0.91, 0.002, 0.028, 0.026, 14),
            _oval_ring(palm_x, 0.86, 0.010, 0.022, 0.038, 14),
            _oval_ring(palm_x, 0.825, 0.012, 0.019, 0.036, 14),
        ]
        pp, puv, pj, pw, pi = make_loft_tube(
            palm_rings, [(b_ha, b_fa, 0.2), (b_ha, b_fn, 0.1), (b_ha, b_fn, 0.35)], closed_caps=True
        )
        parts.append(MeshPart("LeftPalm" if is_left else "RightPalm", "body_skin", pp, compute_smooth_normals(pp, pi), puv, pj, pw, pi))

        # 5 Articulated Fingers per Hand
        finger_offsets = [
            ("Thumb", -sign * 0.012, 0.868, 0.036, 0.034, 0.010),
            ("Index", 0.0, 0.822, 0.034, 0.044, 0.0085),
            ("Middle", 0.0, 0.820, 0.012, 0.048, 0.0085),
            ("Ring", 0.0, 0.821, -0.010, 0.044, 0.0080),
            ("Pinky", 0.0, 0.824, -0.030, 0.036, 0.0072),
        ]
        for fname, dx_f, y_base, dz_f, flen, frad in finger_offsets:
            fx = palm_x + dx_f
            f_rings = [
                _oval_ring(fx, y_base, dz_f, frad, frad, 10),
                _oval_ring(fx - sign * 0.008, y_base - flen * 0.55, dz_f + 0.006, frad * 0.9, frad * 0.9, 10),
                _oval_ring(fx - sign * 0.020, y_base - flen * 0.95, dz_f + 0.010, frad * 0.72, frad * 0.72, 10),
            ]
            fgp, fguv, fgj, fgw, fgi = make_loft_tube(
                f_rings, [(b_ha, b_fn, 0.3), (b_fn, b_ha, 0.2), (b_fn, b_ha, 0.05)], closed_caps=True
            )
            parts.append(
                MeshPart(
                    f"{'Left' if is_left else 'Right'}{fname}",
                    "body_skin",
                    fgp,
                    compute_smooth_normals(fgp, fgi),
                    fguv,
                    fgj,
                    fgw,
                    fgi,
                )
            )

    # 4. White Churidar Pajama Legs & Grounded Formal Leather Shoes
    for is_left in (True, False):
        sign = 1.0 if is_left else -1.0
        b_th = 13 if is_left else 16
        b_sh = 14 if is_left else 17
        b_ft = 15 if is_left else 18
        lx = sign * 0.104 * bw

        leg_specs = [
            (0.91, 0.088 * bw, 0.092 * bw, (b_th, 0, 0.35)),
            (0.72, 0.076 * bw, 0.080 * bw, (b_th, b_sh, 0.05)),
            (0.51, 0.058 * bw, 0.060 * bw, (b_th, b_sh, 0.50)),
            (0.32, 0.056 * bw, 0.058 * bw, (b_sh, b_th, 0.10)),
            (0.18, 0.048 * bw, 0.050 * bw, (b_sh, b_ft, 0.25)),
            (0.14, 0.052 * bw, 0.054 * bw, (b_sh, b_ft, 0.35)),  # Churidar ankle gather
            (0.10, 0.044 * bw, 0.046 * bw, (b_sh, b_ft, 0.50)),
        ]
        l_rings = [_oval_ring(lx, y, 0.0, rx, rz, 20) for y, rx, rz, _ in leg_specs]
        l_bones = [b for _, _, _, b in leg_specs]
        lp, luv, lj, lw, li = make_loft_tube(l_rings, l_bones, closed_caps=True)
        parts.append(
            MeshPart(
                "LeftChuridar" if is_left else "RightChuridar",
                "kurta",
                lp,
                compute_smooth_normals(lp, li),
                luv,
                lj,
                lw,
                li,
            )
        )

        # Grounded Dark Leather Shoe / Mojari (y = 0.000 flush)
        shoe_rings = [
            _oval_ring(lx, 0.000, 0.048, 0.052, 0.118, 16),
            _oval_ring(lx, 0.028, 0.052, 0.050, 0.114, 16),
            _oval_ring(lx, 0.068, 0.032, 0.044, 0.086, 16),
            _oval_ring(lx, 0.105, 0.004, 0.042, 0.046, 16),
        ]
        shp, shuv, shj, shw, shi = make_loft_tube(
            shoe_rings, [(b_ft, b_sh, 0.05), (b_ft, b_sh, 0.05), (b_ft, b_sh, 0.15), (b_ft, b_sh, 0.45)], closed_caps=True
        )
        parts.append(
            MeshPart(
                "LeftShoe" if is_left else "RightShoe",
                "footwear",
                shp,
                compute_smooth_normals(shp, shi),
                shuv,
                shj,
                shw,
                shi,
            )
        )

    # 5. Sleek Handheld Microphone cleanly positioned in RightHand (no chest overlap)
    hx = -0.25 * bw
    hy = 0.84
    sh_p, sh_uv, sh_j, sh_w, sh_i = _quad_box(hx - 0.01, hy + 0.05, 0.095, 0.010, 0.075, 0.010, 12, rot_x=0.35)
    parts.append(MeshPart("MitronMicHandle", "dark_glass", sh_p, compute_smooth_normals(sh_p, sh_i), sh_uv, sh_j, sh_w, sh_i))
    mh_p, mh_uv, mh_j, mh_w, mh_i = make_uv_sphere((hx - 0.01, hy + 0.125, 0.128), (0.022, 0.024, 0.022), 12, 14, 10)
    parts.append(MeshPart("MitronMicHead", "metal", mh_p, compute_smooth_normals(mh_p, mh_i), mh_uv, mh_j, mh_w, mh_i))

    # Lofts built top-down (sleeves, legs, fingers) come out inside-out: make every closed part face outward
    pre_oriented = {"KurtaFrontPanel", "KurtaBackPanel", "MitronJacketPlacket", "MitronChestPocket", "MitronHipPocket"}
    return [p if p.name in pre_oriented else _orient(p) for p in parts]


def build_mitron_complete_parts() -> list[MeshPart]:
    return [
        *build_mitron_head_and_face(head_center_y=1.60),
        *build_mitron_full_body_and_attire(build_width=1.07),
    ]

