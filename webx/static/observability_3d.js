/* 3D Three.js WebGL2 Command Deck Topology + Zero-Dependency Canvas2D 3D-Projection Fallback */

const SUBSYSTEM_META = [
  { key: "bridge", label: "Bridge API", color: 0x38bdf8, hex: "#38bdf8" },
  { key: "polyskill", label: "PolySkill", color: 0x10b981, hex: "#10b981" },
  { key: "deep_research", label: "Deep Research", color: 0x2dd4bf, hex: "#2dd4bf" },
  { key: "comments", label: "Comment AI", color: 0xf59e0b, hex: "#f59e0b" },
  { key: "policygate", label: "PolicyGate", color: 0xf43f5e, hex: "#f43f5e" },
  { key: "lenses", label: "Webx Lenses", color: 0x60a5fa, hex: "#60a5fa" },
];

export async function createObservability3DStage({ container, hudLayer, tooltipEl, modeBadgeEl }) {
  try {
    const THREE = await import("three");
    const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
    return initThreeScene({ THREE, OrbitControls, container, hudLayer, tooltipEl, modeBadgeEl });
  } catch (_err) {
    return initCanvas2DFallback({ container, hudLayer, tooltipEl, modeBadgeEl });
  }
}

function initThreeScene({ THREE, OrbitControls, container, hudLayer, tooltipEl, modeBadgeEl }) {
  const width = container.clientWidth || 720;
  const height = container.clientHeight || 420;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.setClearColor(0x06090f, 1);
  container.appendChild(renderer.domElement);
  if (modeBadgeEl) modeBadgeEl.textContent = "WEBGL2 3D";

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x06090f, 0.036);

  const camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 140);
  camera.position.set(0, 8.2, 16.5);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.minDistance = 6.5;
  controls.maxDistance = 32;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.55;

  // Custom GLSL Reactive Telemetry Floor Grid
  const floorUniforms = {
    uTime: { value: 0 },
    uRippleStart: { value: -10 },
    uRippleColor: { value: new THREE.Color(0x38bdf8) },
  };
  const floorMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: floorUniforms,
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uRippleStart;
      uniform vec3 uRippleColor;
      varying vec3 vWorldPos;
      void main() {
        vec2 coord = vWorldPos.xz;
        vec2 grid = abs(fract(coord * 0.5 - 0.5) - 0.5) / fwidth(coord * 0.5);
        float line = min(grid.x, grid.y);
        float gridAlpha = 1.0 - min(line, 1.0);
        float dist = length(coord);
        float fade = smoothstep(26.0, 2.0, dist);
        float age = uTime - uRippleStart;
        float waveRadius = age * 14.0;
        float ring = smoothstep(1.2, 0.0, abs(dist - waveRadius)) * exp(-max(age, 0.0) * 1.4) * step(0.0, age);
        vec3 baseCol = vec3(0.09, 0.16, 0.24);
        vec3 col = mix(baseCol, uRippleColor, clamp(ring * 1.6, 0.0, 1.0));
        float alpha = (gridAlpha * 0.28 + ring * 0.45) * fade;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(64, 64), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -2.2;
  scene.add(floor);

  // Central Webx Core Assembly (Fresnel Core + Wireframe Icosahedron + 2 Orbital Rings)
  const coreGroup = new THREE.Group();
  scene.add(coreGroup);

  const coreUniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(0x38bdf8) },
    uGlow: { value: 0.7 },
  };
  const coreShader = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: coreUniforms,
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uGlow;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float fresnel = pow(1.0 - max(dot(vNormal, vViewDir), 0.0), 2.4);
        gl_FragColor = vec4(uColor * (0.45 + fresnel * 1.4), 0.28 + fresnel * 0.65 * uGlow);
      }
    `,
  });
  const coreMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15, 2), coreShader);
  const coreWire = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.36, 1),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true, transparent: true, opacity: 0.55 })
  );
  const ring1 = new THREE.Mesh(
    new THREE.TorusGeometry(1.95, 0.025, 12, 64),
    new THREE.MeshBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.65 })
  );
  ring1.rotation.x = Math.PI * 0.38;
  const ring2 = new THREE.Mesh(
    new THREE.TorusGeometry(2.35, 0.02, 12, 64),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 })
  );
  ring2.rotation.y = Math.PI * 0.25;
  coreGroup.add(coreMesh, coreWire, ring1, ring2);

  // Subsystem Satellite Nodes
  const subsystemNodes = new Map();
  const pickables = [];
  const subRadius = 5.4;
  SUBSYSTEM_META.forEach((meta, idx) => {
    const angle = (idx / SUBSYSTEM_META.length) * Math.PI * 2 - Math.PI / 2;
    const pos = new THREE.Vector3(Math.cos(angle) * subRadius, 0.25 + (idx % 2) * 0.45, Math.sin(angle) * subRadius);

    const geo = idx % 2 === 0 ? new THREE.OctahedronGeometry(0.46, 0) : new THREE.DodecahedronGeometry(0.44, 0);
    const mat = new THREE.MeshBasicMaterial({ color: meta.color, wireframe: true, transparent: true, opacity: 0.9 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    mesh.userData = { kind: "subsystem", key: meta.key, label: meta.label, count: 0, errors: 0, avgMs: 0 };
    scene.add(mesh);
    pickables.push(mesh);

    const innerDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 16, 16),
      new THREE.MeshBasicMaterial({ color: meta.color })
    );
    mesh.add(innerDot);

    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), pos]);
    const lineMat = new THREE.LineBasicMaterial({ color: meta.color, transparent: true, opacity: 0.24 });
    const filament = new THREE.Line(lineGeo, lineMat);
    scene.add(filament);

    const hud = document.createElement("div");
    hud.className = "hud-tag";
    const titleEl = document.createElement("div");
    titleEl.className = "hud-title";
    titleEl.textContent = meta.label;
    const statEl = document.createElement("div");
    statEl.className = "hud-stat";
    statEl.textContent = "0 hits · 0 ms";
    hud.append(titleEl, statEl);
    hudLayer.appendChild(hud);

    subsystemNodes.set(meta.key, { meta, mesh, filament, hud, statEl, pos });
  });

  // Dynamic Active Device Nodes on outer orbital ring
  const deviceNodes = new Map();
  const devRadius = 9.0;

  function syncDevices(activeDevices) {
    const seen = new Set();
    const list = Array.isArray(activeDevices) ? activeDevices : [];
    list.forEach((d, idx) => {
      seen.add(d.clientId);
      let dn = deviceNodes.get(d.clientId);
      const angle = (idx / Math.max(list.length, 1)) * Math.PI * 2 + 0.4;
      const targetPos = new THREE.Vector3(Math.cos(angle) * devRadius, -0.4, Math.sin(angle) * devRadius);
      if (!dn) {
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.42, 0.42, 0.42),
          new THREE.MeshBasicMaterial({ color: 0xe2e8f0, wireframe: true })
        );
        mesh.position.copy(targetPos);
        mesh.userData = { kind: "device", clientId: d.clientId, label: d.deviceLabel || d.clientId, count: d.requestCount || 0 };
        scene.add(mesh);
        pickables.push(mesh);

        const lineGeo = new THREE.BufferGeometry().setFromPoints([targetPos, new THREE.Vector3(0, 0, 0)]);
        const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.16 }));
        scene.add(line);

        const hud = document.createElement("div");
        hud.className = "hud-tag hud-device";
        hud.textContent = d.deviceLabel || d.clientId;
        hudLayer.appendChild(hud);

        dn = { mesh, line, hud, pos: targetPos.clone(), targetPos };
        deviceNodes.set(d.clientId, dn);
      } else {
        dn.targetPos.copy(targetPos);
        dn.mesh.userData.count = d.requestCount || 0;
        dn.mesh.userData.label = d.deviceLabel || d.clientId;
        dn.hud.textContent = `${d.deviceLabel || d.clientId} (${d.requestCount || 0})`;
      }
    });
    for (const [cid, dn] of deviceNodes.entries()) {
      if (!seen.has(cid)) {
        scene.remove(dn.mesh);
        scene.remove(dn.line);
        dn.hud.remove();
        deviceNodes.delete(cid);
      }
    }
  }

  // Real-time 3D Packet Beams & Shockwaves
  const packets = [];
  const shockwaves = [];

  function spawnShockwave(pos, colorHex) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.45, 0.045, 10, 36),
      new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.95 })
    );
    ring.position.copy(pos);
    ring.rotation.x = Math.PI / 2;
    scene.add(ring);
    shockwaves.push({ mesh: ring, age: 0 });
  }

  function firePacket(ev) {
    if (!ev) return;
    const isErr = !ev.ok || Number(ev.statusCode || 200) >= 400;
    const col = isErr ? 0xf43f5e : (Number(ev.latencyMs || 0) >= 250 ? 0xf59e0b : 0x10b981);
    const subKey = ev.subsystem === "ollama" ? "bridge" : (ev.subsystem || "bridge");
    const subNode = subsystemNodes.get(subKey) || subsystemNodes.get("bridge");
    const devNode = deviceNodes.get(ev.clientId);
    const startPos = devNode ? devNode.pos.clone() : new THREE.Vector3(0, 2.2, 8.2);
    const midPos = new THREE.Vector3(0, 0.3, 0);
    const endPos = subNode ? subNode.pos.clone() : new THREE.Vector3(0, 0, -5);

    const curve = new THREE.QuadraticBezierCurve3(startPos, midPos, endPos);
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 12, 12),
      new THREE.MeshBasicMaterial({ color: col })
    );
    scene.add(dot);

    const trailPts = curve.getPoints(24);
    const trailGeo = new THREE.BufferGeometry().setFromPoints(trailPts);
    const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.7 }));
    scene.add(trail);

    packets.push({ dot, trail, curve, t: 0, speed: 1.55 });
    floorUniforms.uRippleStart.value = floorUniforms.uTime.value;
    floorUniforms.uRippleColor.value.setHex(col);
    if (isErr) {
      spawnShockwave(endPos, 0xf43f5e);
      spawnShockwave(new THREE.Vector3(0, 0, 0), 0xf43f5e);
    }
  }

  // Hover Raycasting Tooltip
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2(-99, -99);
  renderer.domElement.addEventListener("pointermove", (e) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickables, false);
    if (hits.length && tooltipEl) {
      const ud = hits[0].object.userData || {};
      tooltipEl.hidden = false;
      tooltipEl.style.left = `${e.clientX - rect.left + 12}px`;
      tooltipEl.style.top = `${e.clientY - rect.top + 12}px`;
      tooltipEl.textContent = ud.kind === "subsystem"
        ? `${ud.label}: ${ud.count} hits · ${ud.errors} err · ${ud.avgMs} ms avg`
        : `${ud.label}: ${ud.count} requests`;
    } else if (tooltipEl) {
      tooltipEl.hidden = true;
    }
  });
  renderer.domElement.addEventListener("pointerleave", () => { if (tooltipEl) tooltipEl.hidden = true; });

  let spinRate = 1.0;
  let camTargetPos = null;
  let paused = false;

  function setPreset(name) {
    if (name === "orbit") camTargetPos = new THREE.Vector3(0, 8.2, 16.5);
    else if (name === "top") camTargetPos = new THREE.Vector3(0, 20.5, 0.1);
    else if (name === "core") camTargetPos = new THREE.Vector3(0, 3.2, 7.2);
  }

  function togglePause() {
    paused = !paused;
    controls.autoRotate = !paused;
    return paused;
  }

  function updateSnapshot(snap) {
    if (!snap) return;
    const rpm = Number(snap.requestsPerMin || 0);
    const errPct = Number(snap.errorRatePct || 0);
    spinRate = 1.0 + Math.min(rpm / 15.0, 3.5);
    coreUniforms.uGlow.value = 0.65 + Math.min(rpm / 20.0, 0.85);
    coreUniforms.uColor.value.setHex(errPct >= 10 ? 0xf43f5e : (errPct > 0 ? 0xf59e0b : 0x38bdf8));

    const sc = snap.subsystemCounts || {};
    for (const [k, node] of subsystemNodes.entries()) {
      const st = sc[k] || { count: 0, errors: 0, avgMs: 0 };
      node.mesh.userData.count = st.count;
      node.mesh.userData.errors = st.errors;
      node.mesh.userData.avgMs = st.avgMs;
      node.statEl.textContent = `${st.count} hits · ${Number(st.avgMs || 0).toFixed(0)} ms`;
      node.filament.material.opacity = st.count > 0 ? 0.52 : 0.2;
    }
    syncDevices(snap.activeDevices || []);
  }

  const projVec = new THREE.Vector3();
  function projectHud(pos, el) {
    projVec.copy(pos).project(camera);
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    if (projVec.z > 1) { el.style.opacity = "0"; return; }
    el.style.opacity = "1";
    el.style.transform = `translate(-50%, -50%) translate(${(projVec.x * 0.5 + 0.5) * w}px, ${(-projVec.y * 0.5 + 0.5) * h}px)`;
  }

  let rafId = 0;
  let lastT = performance.now();
  function animate(now) {
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    floorUniforms.uTime.value += dt;
    coreUniforms.uTime.value += dt;

    if (!paused) {
      coreWire.rotation.y += dt * 0.45 * spinRate;
      ring1.rotation.z += dt * 0.65 * spinRate;
      ring2.rotation.x -= dt * 0.52 * spinRate;
      for (const n of subsystemNodes.values()) {
        n.mesh.rotation.y += dt * 0.5;
      }
    }

    for (const dn of deviceNodes.values()) {
      dn.pos.lerp(dn.targetPos, 0.08);
      dn.mesh.position.copy(dn.pos);
      dn.line.geometry.setFromPoints([dn.pos, new THREE.Vector3(0, 0, 0)]);
      projectHud(dn.pos.clone().add(new THREE.Vector3(0, 0.65, 0)), dn.hud);
    }

    for (const n of subsystemNodes.values()) {
      projectHud(n.pos.clone().add(new THREE.Vector3(0, 0.85, 0)), n.hud);
    }

    for (let i = packets.length - 1; i >= 0; i -= 1) {
      const p = packets[i];
      p.t += dt * p.speed;
      if (p.t >= 1) {
        scene.remove(p.dot);
        scene.remove(p.trail);
        packets.splice(i, 1);
      } else {
        p.dot.position.copy(p.curve.getPoint(p.t));
        p.trail.material.opacity = 0.7 * (1 - p.t);
      }
    }

    for (let i = shockwaves.length - 1; i >= 0; i -= 1) {
      const sw = shockwaves[i];
      sw.age += dt * 1.4;
      const scale = 1 + sw.age * 4.5;
      sw.mesh.scale.set(scale, scale, scale);
      sw.mesh.material.opacity = Math.max(0, 0.9 - sw.age);
      if (sw.age >= 0.9) {
        scene.remove(sw.mesh);
        shockwaves.splice(i, 1);
      }
    }

    if (camTargetPos) {
      camera.position.lerp(camTargetPos, 0.08);
      if (camera.position.distanceTo(camTargetPos) < 0.08) camTargetPos = null;
    }

    controls.update();
    renderer.render(scene, camera);
  }
  rafId = requestAnimationFrame(animate);

  const onResize = () => {
    const w = container.clientWidth || 720;
    const h = container.clientHeight || 420;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener("resize", onResize);

  return {
    updateSnapshot,
    firePacket,
    setPreset,
    togglePause,
    destroy: () => { cancelAnimationFrame(rafId); window.removeEventListener("resize", onResize); renderer.dispose(); },
  };
}

function initCanvas2DFallback({ container, hudLayer, modeBadgeEl }) {
  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  container.appendChild(canvas);
  if (modeBadgeEl) modeBadgeEl.textContent = "CANVAS 3D";

  const ctx = canvas.getContext("2d");
  let angle = 0;
  let paused = false;
  let snap = null;
  const packets = [];

  function firePacket(ev) {
    if (!ev) return;
    const isErr = !ev.ok || Number(ev.statusCode || 200) >= 400;
    const col = isErr ? "#f43f5e" : (Number(ev.latencyMs || 0) >= 250 ? "#f59e0b" : "#10b981");
    packets.push({ sub: ev.subsystem || "bridge", t: 0, col });
  }

  function updateSnapshot(s) { snap = s; }
  function togglePause() { paused = !paused; return paused; }
  function setPreset() {}

  function draw() {
    requestAnimationFrame(draw);
    const w = canvas.width = (container.clientWidth || 720) * (window.devicePixelRatio || 1);
    const h = canvas.height = (container.clientHeight || 420) * (window.devicePixelRatio || 1);
    ctx.fillStyle = "#06090f";
    ctx.fillRect(0, 0, w, h);
    if (!paused) angle += 0.008;

    const cx = w / 2, cy = h / 2;
    const rx = Math.min(w, h) * 0.34;
    const ry = rx * 0.45;

    ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Core
    ctx.fillStyle = "rgba(56, 189, 248, 0.22)";
    ctx.beginPath();
    ctx.arc(cx, cy, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.stroke();

    const sc = (snap && snap.subsystemCounts) || {};
    SUBSYSTEM_META.forEach((m, i) => {
      const a = angle + (i / SUBSYSTEM_META.length) * Math.PI * 2;
      const x = cx + Math.cos(a) * rx;
      const y = cy + Math.sin(a) * ry;
      ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(x, y);
      ctx.stroke();

      ctx.fillStyle = m.hex;
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fill();

      const st = sc[m.key] || { count: 0 };
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "11px monospace";
      ctx.fillText(`${m.label} (${st.count})`, x + 12, y + 4);
    });

    for (let i = packets.length - 1; i >= 0; i -= 1) {
      const p = packets[i];
      p.t += 0.03;
      if (p.t >= 1) { packets.splice(i, 1); continue; }
      const idx = Math.max(0, SUBSYSTEM_META.findIndex((m) => m.key === p.sub));
      const a = angle + (idx / SUBSYSTEM_META.length) * Math.PI * 2;
      const tx = cx + Math.cos(a) * rx;
      const ty = cy + Math.sin(a) * ry;
      const px = cx + (tx - cx) * p.t;
      const py = cy + (ty - cy) * p.t;
      ctx.fillStyle = p.col;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  requestAnimationFrame(draw);

  return { updateSnapshot, firePacket, setPreset, togglePause, destroy: () => {} };
}
