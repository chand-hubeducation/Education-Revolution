import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { useApp } from '../context/AppContext';
import { IMAGES } from '../data/instituteCatalog';
import { SafeImage } from '../components/SafeImage';
import { SimulationStage2D, computeLiveMetrics } from '../components/SimulationStage2D';
import {
  fetchSimulationDetailApi,
  fetchSimulationsApi,
  saveSimulationObservationApi,
} from '../services/apiService';
import { saveSimulationObservation as saveFirestoreObservation } from '../services/dbService';
import { SimulationCatalogItem, SimulationObservationRecord } from '../types';

function buildPresetGroup(
  preset: string,
  params: Record<string, number>
): { group: THREE.Group; animate: (t: number) => void } {
  const group = new THREE.Group();
  let animate = (t: number) => {
    group.rotation.y = t * 0.4;
  };

  if (preset === 'h2o' || preset === 'molecular_polar') {
    const oGeo = new THREE.SphereGeometry(0.68, 36, 28);
    const oMat = new THREE.MeshStandardMaterial({ color: 0xba1a1a, roughness: 0.28, metalness: 0.15 });
    const oxygen = new THREE.Mesh(oGeo, oMat);
    oxygen.position.set(0, 0.25, 0);
    group.add(oxygen);

    const deg = Number.isFinite(params.angle) ? params.angle : 104.5;
    const halfAngle = (deg / 2) * (Math.PI / 180);
    const bondLen = 1.65;
    const hGeo = new THREE.SphereGeometry(0.36, 32, 24);
    const hMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.25, metalness: 0.2 });
    const bondMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.35, metalness: 0.5 });

    [-1, 1].forEach((dir) => {
      const hx = dir * Math.sin(halfAngle) * bondLen;
      const hy = 0.25 - Math.cos(halfAngle) * bondLen;
      const hMesh = new THREE.Mesh(hGeo, hMat);
      hMesh.position.set(hx, hy, 0);
      group.add(hMesh);

      const start = new THREE.Vector3(0, 0.25, 0);
      const end = new THREE.Vector3(hx, hy, 0);
      const mid = start.clone().add(end).multiplyScalar(0.5);
      const cylGeo = new THREE.CylinderGeometry(0.09, 0.09, start.distanceTo(end), 16);
      const bond = new THREE.Mesh(cylGeo, bondMat);
      bond.position.copy(mid);
      bond.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(start).normalize());
      group.add(bond);
    });

    const lobeGeo = new THREE.SphereGeometry(0.32, 20, 16);
    lobeGeo.scale(0.85, 1.45, 0.85);
    const lobeMat = new THREE.MeshStandardMaterial({
      color: 0xd2bbff,
      transparent: true,
      opacity: 0.35,
      roughness: 0.2,
    });
    [-0.55, 0.55].forEach((zOff) => {
      const lobe = new THREE.Mesh(lobeGeo, lobeMat);
      lobe.position.set(0, 1.05, zOff);
      lobe.rotation.x = zOff > 0 ? 0.5 : -0.5;
      group.add(lobe);
    });
  } else if (preset === 'carbon') {
    const nucGeo = new THREE.SphereGeometry(0.42, 32, 24);
    const nucMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.3, metalness: 0.2 });
    group.add(new THREE.Mesh(nucGeo, nucMat));

    const ringMat = new THREE.MeshStandardMaterial({ color: 0x93c5fd, roughness: 0.4, metalness: 0.4 });
    const elecGeo = new THREE.SphereGeometry(0.11, 20, 16);
    const elecMat = new THREE.MeshStandardMaterial({
      color: 0xe9d5ff,
      emissive: 0x7c3aed,
      emissiveIntensity: 0.45,
      roughness: 0.2,
    });

    const ring1 = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.02, 12, 64), ringMat);
    ring1.rotation.x = Math.PI / 2;
    group.add(ring1);

    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.02, 12, 72), ringMat);
    ring2.rotation.x = Math.PI / 2.3;
    ring2.rotation.y = 0.25;
    group.add(ring2);

    const kElectrons = [0, Math.PI].map((phase) => {
      const m = new THREE.Mesh(elecGeo, elecMat);
      group.add(m);
      return { m, phase };
    });
    const valCount = Math.max(1, Math.min(8, Math.round(params.valence || 4)));
    const lElectrons = Array.from({ length: valCount }, (_, i) => {
      const m = new THREE.Mesh(elecGeo, elecMat);
      group.add(m);
      return { m, phase: (i * Math.PI * 2) / valCount };
    });

    animate = (t: number) => {
      group.rotation.y = t * 0.22;
      kElectrons.forEach(({ m, phase }) => {
        const a = t * 1.6 + phase;
        m.position.set(Math.cos(a) * 1.1, 0, Math.sin(a) * 1.1);
      });
      lElectrons.forEach(({ m, phase }) => {
        const a = -t * 1.1 + phase;
        m.position.set(Math.cos(a) * 1.85, Math.sin(a) * 0.35, Math.sin(a) * 1.85);
      });
    };
  } else if (preset === 'cell') {
    const membraneGeo = new THREE.SphereGeometry(1.8, 36, 28);
    membraneGeo.scale(1.35, 0.85, 1.0);
    const membraneMat = new THREE.MeshStandardMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.24,
      roughness: 0.15,
      metalness: 0.1,
    });
    group.add(new THREE.Mesh(membraneGeo, membraneMat));

    const nucGeo = new THREE.SphereGeometry(0.56, 32, 24);
    const nucMat = new THREE.MeshStandardMaterial({ color: 0x5a00c6, roughness: 0.35 });
    const nuc = new THREE.Mesh(nucGeo, nucMat);
    nuc.position.set(-0.65, 0.1, 0.1);
    group.add(nuc);

    const mitoGeo = new THREE.CapsuleGeometry(0.18, 0.45, 8, 16);
    const mitoMat = new THREE.MeshStandardMaterial({ color: 0xba1a1a, roughness: 0.35 });
    [
      [0.8, 0.35, 0.3],
      [0.65, -0.45, -0.3],
    ].forEach(([x, y, z]) => {
      const m = new THREE.Mesh(mitoGeo, mitoMat);
      m.position.set(x, y, z);
      m.rotation.z = 0.7;
      group.add(m);
    });

    const golgiMat = new THREE.MeshStandardMaterial({ color: 0xb7c4ff, roughness: 0.3 });
    [0, 1, 2].forEach((idx) => {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(0.32 + idx * 0.09, 0.04, 10, 28, Math.PI * 0.9), golgiMat);
      arc.position.set(0.55, -0.25, 0.4);
      arc.rotation.x = 0.5;
      group.add(arc);
    });
  } else if (preset === 'lattice_nacl') {
    const naMat = new THREE.MeshStandardMaterial({ color: 0x7c3aed, roughness: 0.25, metalness: 0.25 });
    const clMat = new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.3, metalness: 0.2 });
    const bondMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4 });
    const spacing = Number.isFinite(params.spacing) ? Math.max(0.75, Math.min(1.4, params.spacing / 2.8)) : 1.0;

    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -1; z <= 1; z++) {
          const isCl = (Math.abs(x + y + z) % 2) === 0;
          const ion = new THREE.Mesh(
            new THREE.SphereGeometry(isCl ? 0.26 : 0.18, 22, 18),
            isCl ? clMat : naMat
          );
          ion.position.set(x * spacing, y * spacing, z * spacing);
          group.add(ion);
        }
      }
    }
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(spacing * 2, spacing * 2, spacing * 2),
      new THREE.MeshStandardMaterial({ color: 0x60a5fa, wireframe: true, transparent: true, opacity: 0.45 })
    );
    group.add(frame);
    void bondMat;
  } else if (preset === 'dna_helix') {
    const turns = Number.isFinite(params.basePairs) ? Math.max(8, Math.min(18, Math.round(params.basePairs))) : 12;
    const strandA = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.3 });
    const strandB = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3 });
    const rungMat = new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.35 });
    const cylGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.9, 10);
    const nucGeo = new THREE.SphereGeometry(0.16, 18, 14);

    for (let i = 0; i < turns; i++) {
      const y = (i - (turns - 1) / 2) * 0.28;
      const theta = i * 0.58;
      const ax = Math.cos(theta) * 0.95;
      const az = Math.sin(theta) * 0.95;

      const nodeA = new THREE.Mesh(nucGeo, strandA);
      nodeA.position.set(ax, y, az);
      group.add(nodeA);

      const nodeB = new THREE.Mesh(nucGeo, strandB);
      nodeB.position.set(-ax, y, -az);
      group.add(nodeB);

      const rung = new THREE.Mesh(cylGeo, rungMat);
      rung.position.set(0, y, 0);
      rung.rotation.z = Math.PI / 2;
      rung.rotation.y = -theta;
      group.add(rung);
    }
  } else if (preset === 'solid_3d') {
    const r = Number.isFinite(params.radius) ? Math.max(0.5, Math.min(2.0, params.radius / 3.5)) : 1.1;
    const h = Number.isFinite(params.height) ? Math.max(0.8, Math.min(2.8, params.height / 4)) : 1.9;
    const matShell = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      roughness: 0.2,
      metalness: 0.15,
    });
    const wireMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, wireframe: true });
    const coneGeo = new THREE.ConeGeometry(r, h, 32);
    group.add(new THREE.Mesh(coneGeo, matShell));
    group.add(new THREE.Mesh(coneGeo, wireMat));
  } else {
    // Solenoid magnetic field
    const copperMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.25, metalness: 0.82 });
    const count = Number.isFinite(params.turns) ? Math.max(5, Math.min(13, Math.round(params.turns / 80))) : 9;
    const half = Math.floor(count / 2);
    for (let i = -half; i <= half; i++) {
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.06, 14, 48), copperMat);
      coil.position.x = i * 0.28;
      coil.rotation.y = Math.PI / 2;
      group.add(coil);
    }
    const fluxIntensity = Number.isFinite(params.current) ? Math.min(1, params.current / 8) : 0.5;
    const fluxMat = new THREE.MeshStandardMaterial({
      color: 0x60a5fa,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.25 + fluxIntensity * 0.55,
      roughness: 0.2,
    });
    [-0.4, 0, 0.4].forEach((yOff) => {
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 3.4, 12), fluxMat);
      line.position.y = yOff;
      line.rotation.z = Math.PI / 2;
      group.add(line);
    });
  }

  return { group, animate };
}

export const SimulationPlayer3D: React.FC = () => {
  const { navigate, currentUser, firebaseUser, simulations, activeSimId, launchSimulation, showToast } = useApp();

  const [catalogList, setCatalogList] = useState<SimulationCatalogItem[]>(simulations);
  const [detailedSim, setDetailedSim] = useState<SimulationCatalogItem | null>(null);
  const [observationsList, setObservationsList] = useState<SimulationObservationRecord[]>([]);

  const fallbackSim =
    catalogList.find((s) => s.simulationId === activeSimId || s.id === activeSimId) || catalogList[0];
  const sim = detailedSim || fallbackSim;

  const [playing, setPlaying] = useState(true);
  const [is3D, setIs3D] = useState(sim?.mode === '3D');
  const [webglFallback, setWebglFallback] = useState(false);
  const [labelsOn, setLabelsOn] = useState(true);
  const [rotationDeg, setRotationDeg] = useState(25);
  const [zoomScale, setZoomScale] = useState(1.0);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [step, setStep] = useState(1);
  const [speed, setSpeed] = useState<'0.5x' | '1.0x' | '2.0x'>('1.0x');
  const [params, setParams] = useState<Record<string, number>>({});
  const [obsNote, setObsNote] = useState('');
  const [savingObs, setSavingObs] = useState(false);

  const threeContainerRef = useRef<HTMLDivElement | null>(null);
  const animAngleRef = useRef(0);
  const playingRef = useRef(playing);
  const speedRef = useRef(speed);
  const rotationRef = useRef(rotationDeg);
  const zoomRef = useRef(zoomScale);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);
  useEffect(() => {
    rotationRef.current = rotationDeg;
  }, [rotationDeg]);
  useEffect(() => {
    zoomRef.current = zoomScale;
  }, [zoomScale]);

  // Fetch full 56 catalog & selected simulation details + observations from backend
  useEffect(() => {
    if (!currentUser) {
      setCatalogList(simulations);
      return;
    }
    let mounted = true;
    void fetchSimulationsApi()
      .then((res) => {
        if (mounted && res.simulations.length) setCatalogList(res.simulations);
      })
      .catch(() => {});

    void fetchSimulationDetailApi(activeSimId)
      .then((res) => {
        if (!mounted) return;
        setDetailedSim(res.simulation);
        setObservationsList(res.observations || []);
      })
      .catch(() => {
        if (mounted) {
          setDetailedSim(null);
          setObservationsList([]);
        }
      });

    return () => {
      mounted = false;
    };
  }, [activeSimId, currentUser, simulations]);

  // Reset controls & mode when simulation changes
  useEffect(() => {
    if (!sim) return;
    setIs3D(sim.mode === '3D');
    setWebglFallback(false);
    setStep(1);
    setZoomScale(1.0);
    setPanOffset({ x: 0, y: 0 });
    const defaults: Record<string, number> = {};
    (sim.controls || []).forEach((c) => {
      defaults[c.key] = c.defaultValue;
    });
    setParams(defaults);
  }, [sim?.simulationId, sim?.id]);

  const rendererKey = sim?.rendererKey || sim?.simPreset || 'h2o';
  const liveMetrics = useMemo(() => computeLiveMetrics(rendererKey, params), [rendererKey, params]);
  const instructionSteps =
    sim?.instructions && sim.instructions.length > 0
      ? sim.instructions
      : [
          'Inspect geometry or schematic labels using interactive pan/orbit and zoom.',
          'Vary parameter sliders above to observe how governing metrics respond.',
          'Record your quantitative conclusion into the Lab Observation Notebook.',
        ];

  const isThreeMode = is3D && !webglFallback;

  // Genuine Three.js WebGL PBR Renderer when isThreeMode === true
  useEffect(() => {
    if (!isThreeMode) return;
    const container = threeContainerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      const testCanvas = document.createElement('canvas');
      const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
      if (!gl) {
        setWebglFallback(true);
        return;
      }
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      setWebglFallback(true);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const width = container.clientWidth || 720;
    const height = container.clientHeight || 420;
    renderer.setSize(width, height);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070c17);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTexture;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
    camera.position.set(0, 1.2, 5.2);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;

    scene.add(new THREE.AmbientLight(0xd5e3ff, 0.7));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
    keyLight.position.set(4, 6, 5);
    scene.add(keyLight);

    const grid = new THREE.GridHelper(10, 20, 0x1d4ed8, 0x16253b);
    grid.position.y = -2.0;
    scene.add(grid);

    const { group, animate } = buildPresetGroup(rendererKey, params);
    scene.add(group);

    const observer = new ResizeObserver((entries) => {
      if (!renderer) return;
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const h = entry.contentRect.height;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        }
      }
    });
    observer.observe(container);

    let rafId = 0;
    const renderLoop = () => {
      const mult = speedRef.current === '0.5x' ? 0.5 : speedRef.current === '2.0x' ? 2.0 : 1.0;
      if (playingRef.current) {
        animAngleRef.current += 0.015 * mult;
      }
      animate(animAngleRef.current + (rotationRef.current * Math.PI) / 180);
      group.scale.setScalar(zoomRef.current);
      controls.update();
      renderer?.render(scene, camera);
      rafId = window.requestAnimationFrame(renderLoop);
    };
    rafId = window.requestAnimationFrame(renderLoop);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      controls.dispose();
      envTexture.dispose();
      pmrem.dispose();
      renderer?.dispose();
      if (renderer?.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [isThreeMode, rendererKey, params]);

  const handleReset = () => {
    setRotationDeg(25);
    setZoomScale(1.0);
    setPanOffset({ x: 0, y: 0 });
    setStep(1);
    const defaults: Record<string, number> = {};
    (sim?.controls || []).forEach((c) => {
      defaults[c.key] = c.defaultValue;
    });
    setParams(defaults);
  };

  const handleSaveObservation = async () => {
    if (!obsNote.trim() || !sim) return;
    const text = obsNote.trim();
    const targetSimId = sim.simulationId || sim.id;
    setObsNote('');

    if (currentUser) {
      setSavingObs(true);
      try {
        const saved = await saveSimulationObservationApi({
          simulationId: targetSimId,
          observationText: text,
          parameters: params,
        });
        setObservationsList((prev) => [saved.observation, ...prev]);
        if (firebaseUser) {
          void saveFirestoreObservation(targetSimId, currentUser.uid, text).catch(() => {});
        }
        showToast('Lab observation saved to your database notebook.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to save observation.');
      } finally {
        setSavingObs(false);
      }
    } else {
      setObservationsList((prev) => [
        {
          obsId: `local-${Date.now()}`,
          simulationId: targetSimId,
          userUid: 'guest',
          userName: 'Local Preview',
          parameters: params,
          observationText: text,
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      showToast('Observation logged locally.');
    }
  };

  if (!sim) {
    return (
      <div className="min-h-screen bg-dark-background text-white flex flex-col items-center justify-center gap-4 p-6">
        <p className="text-sm">No simulation module selected.</p>
        <button
          type="button"
          onClick={() => navigate('science-lab')}
          className="px-4 py-2 rounded-lg bg-light-secondary text-white text-xs font-semibold cursor-pointer"
        >
          Back to Lab Catalog
        </button>
      </div>
    );
  }

  const speedMult = speed === '0.5x' ? 0.5 : speed === '2.0x' ? 2.0 : 1.0;

  return (
    <div className="min-h-screen bg-dark-background text-dark-on-background flex flex-col">
      <header className="bg-light-primary text-light-on-primary px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 border-b border-light-on-primary/15">
        <div className="flex items-center gap-3">
          <SafeImage
            src={IMAGES.logo}
            alt="ERI Logo"
            className="w-9 h-9 rounded-md object-contain bg-light-surface-container-lowest p-0.5 shrink-0"
            fallbackText="ERI"
          />
          <div>
            <h1 className="font-display text-sm sm:text-base leading-tight">{sim.title}</h1>
            <p className="text-[11px] text-light-primary-container/80">
              {sim.subject} · {sim.classRange} ·{' '}
              {isThreeMode ? '3D WebGL Orbit Stage' : '2D Interactive Canvas (Drag to Pan)'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={sim.simulationId || sim.id}
            onChange={(e) => launchSimulation(e.target.value)}
            aria-label="Switch simulation module"
            className="h-8 px-2.5 rounded bg-light-on-primary/15 text-xs font-semibold text-white border border-white/20 max-w-xs"
          >
            {catalogList
              .filter((s) => s.enabled)
              .map((s) => (
                <option key={s.simulationId || s.id} value={s.simulationId || s.id} className="text-light-primary">
                  [{s.subject}] {s.title}
                </option>
              ))}
          </select>
          <button
            type="button"
            onClick={() => navigate('science-lab')}
            className="px-3 py-1.5 rounded bg-light-secondary text-white text-xs font-semibold cursor-pointer"
          >
            ← 56-Lab Catalog
          </button>
        </div>
      </header>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3">
        {/* Left Controls & Instructions */}
        <aside className="lg:col-span-3 bg-dark-surface-container rounded-xl p-4 space-y-4 overflow-y-auto">
          <div>
            <span className="font-label text-[11px] uppercase tracking-wider text-dark-primary font-semibold">
              Guided Procedure · Step {step} of {instructionSteps.length}
            </span>
            <h2 className="font-title text-sm font-bold text-white mt-1">{sim.title}</h2>
            <p className="text-xs text-dark-on-background/80 mt-1 leading-relaxed">{sim.description}</p>
          </div>

          <div className="p-3 rounded-lg bg-dark-surface-container-high space-y-2 text-xs">
            <p className="font-bold text-dark-primary">Lab Steps</p>
            {instructionSteps.map((txt, idx) => (
              <p
                key={idx}
                onClick={() => setStep(idx + 1)}
                className={`cursor-pointer leading-relaxed ${
                  step === idx + 1 ? 'text-white font-semibold' : 'opacity-65 hover:opacity-90'
                }`}
              >
                {idx + 1}. {txt}
              </p>
            ))}
          </div>

          {/* Parametric Experiment Sliders */}
          <div className="p-3 rounded-lg bg-dark-surface-container-high space-y-3 text-xs">
            <p className="font-bold text-dark-primary">Interactive Parameters</p>
            {(sim.controls || []).map((ctrl) => {
              const currentVal = params[ctrl.key] ?? ctrl.defaultValue;
              return (
                <div key={ctrl.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label htmlFor={`ctrl-${ctrl.key}`} className="font-semibold text-white">
                      {ctrl.label}
                    </label>
                    <span className="font-mono text-dark-primary font-bold">
                      {currentVal} {ctrl.unit}
                    </span>
                  </div>
                  <input
                    id={`ctrl-${ctrl.key}`}
                    type="range"
                    min={ctrl.min}
                    max={ctrl.max}
                    step={ctrl.step}
                    value={currentVal}
                    onChange={(e) => setParams((prev) => ({ ...prev, [ctrl.key]: Number(e.target.value) }))}
                    className="w-full accent-amber-500"
                  />
                  <div className="flex justify-between text-[10px] opacity-55 font-mono">
                    <span>
                      {ctrl.min} {ctrl.unit}
                    </span>
                    <span>
                      {ctrl.max} {ctrl.unit}
                    </span>
                  </div>
                </div>
              );
            })}

            {isThreeMode && (
              <div className="pt-2 border-t border-white/10 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="ctrl-rot" className="font-semibold text-white">
                    3D Axis Rotation
                  </label>
                  <span className="font-mono text-dark-primary font-bold">{rotationDeg}°</span>
                </div>
                <input
                  id="ctrl-rot"
                  type="range"
                  min={-180}
                  max={180}
                  value={rotationDeg}
                  onChange={(e) => setRotationDeg(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
              </div>
            )}

            <div className="pt-2 border-t border-white/10 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="ctrl-zoom" className="font-semibold text-white">
                  Viewport Zoom
                </label>
                <span className="font-mono text-dark-primary font-bold">{zoomScale.toFixed(1)}x</span>
              </div>
              <input
                id="ctrl-zoom"
                type="range"
                min={0.6}
                max={1.8}
                step={0.1}
                value={zoomScale}
                onChange={(e) => setZoomScale(Number(e.target.value))}
                className="w-full accent-amber-500"
              />
            </div>
          </div>
        </aside>

        {/* Center Viewport */}
        <section className="lg:col-span-6 bg-dark-surface-container rounded-xl p-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                className="px-3 py-1.5 rounded-lg bg-light-secondary text-white text-xs font-semibold cursor-pointer"
              >
                {playing ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="px-3 py-1.5 rounded-lg bg-dark-surface-container-high text-xs font-semibold cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setZoomScale((z) => Math.max(0.6, Number((z - 0.1).toFixed(1))))}
                className="px-2.5 py-1.5 rounded-lg bg-dark-surface-container-high text-xs font-mono cursor-pointer"
                aria-label="Zoom out"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => setZoomScale((z) => Math.min(1.8, Number((z + 0.1).toFixed(1))))}
                className="px-2.5 py-1.5 rounded-lg bg-dark-surface-container-high text-xs font-mono cursor-pointer"
                aria-label="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => {
                  setWebglFallback(false);
                  setIs3D((v) => !v);
                }}
                className="px-3 py-1.5 rounded-lg bg-dark-surface-container-high text-xs font-semibold cursor-pointer"
              >
                {isThreeMode ? 'Switch to 2D Canvas' : 'Switch to 3D Stage'}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setLabelsOn((v) => !v)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                labelsOn ? 'bg-success text-white' : 'bg-dark-surface-container-high'
              }`}
            >
              Labels: {labelsOn ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="relative flex-1 min-h-[400px] rounded-xl border border-dark-outline-variant/60 bg-dark-surface-container-lowest overflow-hidden">
            {isThreeMode ? (
              <div ref={threeContainerRef} className="w-full h-full min-h-[400px]" />
            ) : (
              <SimulationStage2D
                sim={sim}
                params={params}
                playing={playing}
                speedMult={speedMult}
                zoomScale={zoomScale}
                panOffset={panOffset}
                labelsOn={labelsOn}
                onPanChange={setPanOffset}
              />
            )}
            {labelsOn && (
              <div className="pointer-events-none absolute top-3 left-3 px-2.5 py-1 rounded bg-black/65 text-[11px] font-mono text-dark-primary">
                {sim.formula}
              </div>
            )}
          </div>
        </section>

        {/* Right Analysis & Observation Notebook */}
        <aside className="lg:col-span-3 bg-dark-surface-container rounded-xl p-4 flex flex-col justify-between gap-4 overflow-y-auto">
          <div className="space-y-3">
            <h3 className="font-title text-sm font-bold text-white">Live Scientific Readout</h3>

            <div className="p-3 rounded-lg bg-dark-surface-container-high space-y-2">
              <div>
                <p className="text-[11px] text-dark-primary">Governing Equation</p>
                <p className="font-mono text-sm font-bold text-white">{sim.formula}</p>
              </div>
              {liveMetrics.length > 0 && (
                <div className="pt-2 border-t border-white/10 space-y-1">
                  {liveMetrics.map((m) => (
                    <div key={m.label} className="flex items-center justify-between text-xs">
                      <span className="text-dark-on-background/75">{m.label}</span>
                      <span className="font-mono font-bold text-emerald-400">{m.value}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {sim.conclusion && (
              <div className="p-3 rounded-lg bg-dark-surface-container-high/70 border border-white/10 space-y-1">
                <p className="text-[11px] font-semibold text-dark-primary">Expected Scientific Conclusion</p>
                <p className="text-xs text-dark-on-background/85 leading-relaxed">{sim.conclusion}</p>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-xs font-semibold text-dark-primary">
                Saved Observations ({observationsList.length})
              </p>
              <div className="space-y-1.5 max-h-44 overflow-y-auto text-xs">
                {observationsList.length === 0 ? (
                  <p className="text-[11px] opacity-65">No saved observations yet for this module.</p>
                ) : (
                  observationsList.map((n) => (
                    <div key={n.obsId} className="p-2 rounded bg-dark-surface-container-high text-dark-on-surface space-y-0.5">
                      <p>{n.observationText}</p>
                      <p className="text-[10px] opacity-60 font-mono">{n.userName}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-2 border-t border-white/10">
            <textarea
              rows={2}
              value={obsNote}
              onChange={(e) => setObsNote(e.target.value)}
              placeholder="Record measured result & conclusion..."
              className="w-full p-2 rounded-lg bg-dark-surface-container-lowest border border-dark-outline-variant text-xs text-white resize-none"
            />
            <button
              type="button"
              disabled={savingObs || !obsNote.trim()}
              onClick={() => void handleSaveObservation()}
              className="w-full py-2 rounded-lg bg-light-secondary text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
            >
              {savingObs ? 'Saving Observation...' : 'Save Lab Observation'}
            </button>
          </div>
        </aside>
      </div>

      <footer className="bg-dark-surface-container border-t border-dark-outline-variant/50 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="px-3 py-1 rounded bg-dark-surface-container-high font-semibold cursor-pointer"
          >
            ← Prev Step
          </button>
          <span className="font-mono px-2">
            Step {step} of {instructionSteps.length}
          </span>
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(instructionSteps.length, s + 1))}
            className="px-3 py-1 rounded bg-light-secondary text-white font-semibold cursor-pointer"
          >
            Next Step →
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-dark-primary mr-1">Speed:</span>
          {(['0.5x', '1.0x', '2.0x'] as const).map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => setSpeed(sp)}
              className={`px-2.5 py-1 rounded font-mono cursor-pointer ${
                speed === sp ? 'bg-light-secondary text-white font-bold' : 'bg-dark-surface-container-high'
              }`}
            >
              {sp}
            </button>
          ))}
        </div>
      </footer>
    </div>
  );
};
