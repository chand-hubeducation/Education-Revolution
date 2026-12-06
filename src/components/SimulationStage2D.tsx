import React, { useEffect, useRef } from 'react';
import { SimulationCatalogItem } from '../types';

interface SimulationStage2DProps {
  sim: SimulationCatalogItem;
  params: Record<string, number>;
  playing: boolean;
  speedMult: number;
  zoomScale: number;
  panOffset: { x: number; y: number };
  labelsOn: boolean;
  onPanChange?: (next: { x: number; y: number }) => void;
}

export function computeLiveMetrics(rendererKey: string, params: Record<string, number>): Array<{ label: string; value: string }> {
  const p = (k: string, def: number) => (Number.isFinite(params[k]) ? params[k] : def);
  switch (rendererKey) {
    case 'solenoid': {
      const I = p('current', 4);
      const n = p('turns', 400);
      const B = 4e-7 * Math.PI * n * I * 1000;
      return [
        { label: 'Axial Field B', value: `${B.toFixed(2)} mT` },
        { label: 'NI Product', value: `${Math.round(n * I)} A·turns/m` },
      ];
    }
    case 'projectile': {
      const u = p('velocity', 28);
      const th = (p('angle', 45) * Math.PI) / 180;
      const g = p('gravity', 9.8);
      const R = (u * u * Math.sin(2 * th)) / g;
      const H = (u * u * Math.sin(th) ** 2) / (2 * g);
      const T = (2 * u * Math.sin(th)) / g;
      return [
        { label: 'Range (R)', value: `${R.toFixed(1)} m` },
        { label: 'Max Height (H)', value: `${H.toFixed(1)} m` },
        { label: 'Flight Time (T)', value: `${T.toFixed(2)} s` },
      ];
    }
    case 'optics_lens': {
      const f = p('focal', 14);
      const u = -p('objDist', 26);
      const denom = 1 / f + 1 / u;
      const v = Math.abs(denom) < 1e-4 ? Infinity : 1 / denom;
      const m = Number.isFinite(v) ? v / u : Infinity;
      return [
        { label: 'Image Dist (v)', value: Number.isFinite(v) ? `${v.toFixed(1)} cm` : 'Infinity' },
        { label: 'Magnification (m)', value: Number.isFinite(m) ? `${m.toFixed(2)}x` : '∞' },
        { label: 'Nature', value: v > 0 ? 'Real & Inverted' : 'Virtual & Upright' },
      ];
    }
    case 'ohms_circuit': {
      const V = p('voltage', 12);
      const r1 = p('r1', 10);
      const r2 = p('r2', 20);
      const rSeries = r1 + r2;
      const rPar = (r1 * r2) / (r1 + r2);
      const iSeries = V / rSeries;
      return [
        { label: 'Series R_eq', value: `${rSeries.toFixed(1)} Ω` },
        { label: 'Series Current', value: `${iSeries.toFixed(2)} A` },
        { label: 'Parallel R_eq', value: `${rPar.toFixed(2)} Ω` },
      ];
    }
    case 'pendulum': {
      const L = p('length', 1.0);
      const g = p('gravity', 9.8);
      const T = 2 * Math.PI * Math.sqrt(L / g);
      return [
        { label: 'Period (T)', value: `${T.toFixed(2)} s` },
        { label: 'Frequency (f)', value: `${(1 / T).toFixed(2)} Hz` },
      ];
    }
    case 'faraday_coil': {
      const N = p('coils', 80);
      const spd = p('speed', 5);
      const emf = (N * spd * 0.045);
      return [
        { label: 'Peak EMF |ε|', value: `${emf.toFixed(2)} V` },
        { label: 'Flux Turns (N)', value: `${N}` },
      ];
    }
    case 'snell_prism': {
      const th1 = p('incident', 40);
      const n2 = p('n2', 1.5);
      const sin2 = Math.sin((th1 * Math.PI) / 180) / n2;
      const th2 = (Math.asin(Math.min(1, sin2)) * 180) / Math.PI;
      const crit = (Math.asin(1 / n2) * 180) / Math.PI;
      return [
        { label: 'Refracted θ₂', value: `${th2.toFixed(1)}°` },
        { label: 'Critical Angle θ_c', value: `${crit.toFixed(1)}°` },
      ];
    }
    case 'double_slit': {
      const lam = p('wavelength', 550);
      const d = p('slitSep', 0.5);
      const beta = (lam * 1e-6 * 1000) / d;
      return [
        { label: 'Fringe Width (β)', value: `${beta.toFixed(2)} mm` },
        { label: 'Spectrum', value: lam < 480 ? 'Violet/Blue' : lam < 580 ? 'Green/Yellow' : 'Orange/Red' },
      ];
    }
    case 'inclined_plane': {
      const th = (p('incline', 30) * Math.PI) / 180;
      const mu = p('mu', 0.3);
      const net = 9.8 * (Math.sin(th) - mu * Math.cos(th));
      return [
        { label: 'Net Accel (a)', value: net > 0 ? `${net.toFixed(2)} m/s²` : '0.00 (Static)' },
        { label: 'Angle of Repose', value: `${((Math.atan(mu) * 180) / Math.PI).toFixed(1)}°` },
      ];
    }
    case 'circular_orbit': {
      const v = p('speed', 8);
      const r = p('radius', 4);
      const m = p('mass', 2);
      const fc = (m * v * v) / r;
      return [
        { label: 'Centripetal Force', value: `${fc.toFixed(1)} N` },
        { label: 'Centripetal Accel', value: `${((v * v) / r).toFixed(1)} m/s²` },
      ];
    }
    case 'rc_circuit': {
      const tau = p('resK', 10) * p('capUf', 100) * 1e-3;
      return [
        { label: 'Time Constant τ', value: `${tau.toFixed(2)} s` },
        { label: 'Full Charge (5τ)', value: `${(5 * tau).toFixed(2)} s` },
      ];
    }
    case 'standing_wave': {
      const n = p('harmonic', 3);
      const v = p('waveSpeed', 240);
      const freq = (n * v) / 2;
      return [
        { label: 'Harmonic Freq', value: `${freq.toFixed(0)} Hz` },
        { label: 'Antinodes / Nodes', value: `${n} / ${n + 1}` },
      ];
    }
    case 'photoelectric': {
      const lam = p('lambdaNm', 300);
      const phi = p('workFn', 2.3);
      const ePhoton = 1240 / lam;
      const kMax = Math.max(0, ePhoton - phi);
      return [
        { label: 'Photon E = hν', value: `${ePhoton.toFixed(2)} eV` },
        { label: 'K_max (e·V_s)', value: `${kMax.toFixed(2)} eV` },
        { label: 'Emission', value: ePhoton >= phi ? 'Active' : 'Below Threshold' },
      ];
    }
    case 'pv_thermo': {
      const T = p('tempK', 350);
      const v2 = p('v2', 6);
      const W = 1 * 8.314 * T * Math.log(v2 / 1);
      return [
        { label: 'Work W (1 mol)', value: `${(W / 1000).toFixed(2)} kJ` },
        { label: 'P₁V₁ = P₂V₂', value: `${(0.0821 * T).toFixed(1)} L·atm` },
      ];
    }
    case 'h2o':
      return [
        { label: 'Bond Angle', value: `${p('angle', 104.5).toFixed(1)}°` },
        { label: 'Polarity', value: '1.85 Debye (Polar)' },
      ];
    case 'carbon':
      return [
        { label: 'Shell Config', value: 'K=2, L=4' },
        { label: 'Valency', value: '4 (Tetravalent)' },
      ];
    case 'titration': {
      const vb = p('volBase', 20);
      const ma = p('acidConc', 0.1);
      const veq = (ma * 25) / 0.1;
      const diff = vb - veq;
      const ph = Math.abs(diff) < 0.4 ? 7.0 : diff < 0 ? Math.max(1, -Math.log10((ma * 25 - 0.1 * vb) / (25 + vb))) : Math.min(13.2, 14 + Math.log10((0.1 * vb - ma * 25) / (25 + vb)));
      return [
        { label: 'Live pH', value: ph.toFixed(2) },
        { label: 'Equiv Vol V_eq', value: `${veq.toFixed(1)} mL` },
      ];
    }
    case 'gas_kinetics': {
      const T = p('tempK', 300);
      const vRms = Math.sqrt((3 * 8.314 * T) / 0.028);
      return [
        { label: 'RMS Speed (N₂)', value: `${vRms.toFixed(0)} m/s` },
        { label: 'Avg KE', value: `${((1.5 * 8.314 * T) / 1000).toFixed(2)} kJ/mol` },
      ];
    }
    case 'equilibrium': {
      const P = p('pressure', 150);
      const Tc = p('tempC', 400);
      const yieldPct = Math.max(5, Math.min(82, 48 * (P / 200) ** 0.55 - (Tc - 300) * 0.11));
      return [
        { label: 'NH₃ Yield', value: `${yieldPct.toFixed(1)}%` },
        { label: 'Le Chatelier', value: P > 150 ? 'Shifts Right' : 'Moderate' },
      ];
    }
    case 'electrochem': {
      const cu = p('cuConc', 1.0);
      const zn = p('znConc', 1.0);
      const eCell = 1.1 - (0.0591 / 2) * Math.log10(zn / cu);
      return [
        { label: 'Nernst E_cell', value: `${eCell.toFixed(3)} V` },
        { label: 'Anode → Cathode', value: 'Zn(s) → Cu²⁺' },
      ];
    }
    case 'activation_energy': {
      const ea = p('ea', 75);
      const T = p('tempK', 320);
      const factor = Math.exp((-ea * 1000) / (8.314 * T)) * 1e12;
      return [
        { label: 'Relative Rate k', value: factor.toFixed(2) },
        { label: 'Barrier (Eₐ)', value: `${ea} kJ/mol` },
      ];
    }
    case 'ph_buffer': {
      const ratio = p('saltRatio', 1.0);
      const pka = p('pka', 4.75);
      return [
        { label: 'Buffer pH', value: (pka + Math.log10(ratio)).toFixed(2) },
        { label: 'Optimal Range', value: `${(pka - 1).toFixed(1)}–${(pka + 1).toFixed(1)}` },
      ];
    }
    case 'heart_ecg': {
      const hr = p('hr', 75);
      const sv = p('sv', 70);
      return [
        { label: 'Cardiac Output', value: `${((hr * sv) / 1000).toFixed(2)} L/min` },
        { label: 'Cycle Duration', value: `${(60 / hr).toFixed(2)} s` },
      ];
    }
    case 'bohr_effect': {
      const ph = p('ph', 7.4);
      const pco2 = p('pco2', 40);
      const p50 = 26.8 + (7.4 - ph) * 28 + (pco2 - 40) * 0.12;
      return [
        { label: 'Hemoglobin P₅₀', value: `${p50.toFixed(1)} mmHg` },
        { label: 'Curve Shift', value: p50 > 27.5 ? 'Right (Unload O₂)' : p50 < 26 ? 'Left (Bind O₂)' : 'Baseline' },
      ];
    }
    case 'respiration_atp': {
      const o2 = p('oxygen', 85);
      const glu = p('glucose', 1);
      const atpPerMol = o2 >= 20 ? 38 : 2;
      return [
        { label: 'Pathway', value: o2 >= 20 ? 'Aerobic ETC' : 'Anaerobic Fermentation' },
        { label: 'Total ATP', value: `${atpPerMol * glu} ATP` },
      ];
    }
    case 'quadratic_graph': {
      const a = p('a', 1);
      const b = p('b', -2);
      const c = p('c', -3);
      const disc = b * b - 4 * a * c;
      const vx = a !== 0 ? -b / (2 * a) : 0;
      return [
        { label: 'Discriminant Δ', value: disc.toFixed(2) },
        { label: 'Vertex x', value: vx.toFixed(2) },
        { label: 'Roots', value: disc > 0 ? '2 Distinct Real' : Math.abs(disc) < 1e-4 ? '1 Repeated' : 'Complex' },
      ];
    }
    case 'unit_circle': {
      const rad = (p('thetaDeg', 45) * Math.PI) / 180;
      return [
        { label: 'sin(θ)', value: Math.sin(rad).toFixed(3) },
        { label: 'cos(θ)', value: Math.cos(rad).toFixed(3) },
      ];
    }
    case 'derivative_tangent': {
      const x0 = p('x0', 1);
      const h = p('hStep', 0.8);
      const fn = (x: number) => 0.25 * x * x * x - x;
      const sec = (fn(x0 + h) - fn(x0)) / h;
      const exact = 0.75 * x0 * x0 - 1;
      return [
        { label: 'Secant Slope', value: sec.toFixed(3) },
        { label: 'Exact f′(x₀)', value: exact.toFixed(3) },
      ];
    }
    case 'riemann_integral': {
      const N = p('rects', 10);
      const b = p('upperB', 4);
      const fn = (x: number) => 0.25 * x * x + 1;
      const dx = b / N;
      let sum = 0;
      for (let i = 0; i < N; i++) sum += fn((i + 0.5) * dx) * dx;
      const exact = (b * b * b) / 12 + b;
      return [
        { label: `Riemann Sum (N=${N})`, value: sum.toFixed(3) },
        { label: 'Exact Integral', value: exact.toFixed(3) },
      ];
    }
    case 'conics': {
      const a = Math.max(p('semiA', 6), p('semiB', 3.5));
      const b = Math.min(p('semiA', 6), p('semiB', 3.5));
      const e = Math.sqrt(Math.max(0, 1 - (b * b) / (a * a)));
      return [
        { label: 'Eccentricity (e)', value: e.toFixed(3) },
        { label: 'Focal Offset c', value: Math.sqrt(Math.max(0, a * a - b * b)).toFixed(2) },
      ];
    }
    case 'matrix_transform': {
      const a = p('m11', 1.5);
      const b = p('m12', 0.5);
      const d = p('m22', 1.0);
      const det = a * d - b * 0.2;
      return [
        { label: 'det(A)', value: det.toFixed(2) },
        { label: 'Area Scale |det|', value: `${Math.abs(det).toFixed(2)}x` },
      ];
    }
    case 'vector_ops': {
      const A = p('magA', 6);
      const B = p('magB', 5);
      const th = (p('angleDeg', 60) * Math.PI) / 180;
      const R = Math.sqrt(A * A + B * B + 2 * A * B * Math.cos(th));
      const dot = A * B * Math.cos(th);
      return [
        { label: '|A + B| Resultant', value: R.toFixed(2) },
        { label: 'Dot Product A·B', value: dot.toFixed(2) },
      ];
    }
    case 'circle_theorem': {
      const arc = p('arcDeg', 180);
      return [
        { label: 'Central ∠AOB', value: `${arc}°` },
        { label: 'Inscribed ∠APB', value: `${(arc / 2).toFixed(1)}°` },
      ];
    }
    default: {
      const entries = Object.entries(params).slice(0, 2);
      if (entries.length === 0) return [{ label: 'Module Mode', value: `${simFallbackSubjectLabel(rendererKey)} Interactive` }];
      return entries.map(([k, v]) => ({ label: k, value: String(v) }));
    }
  }
}

function simFallbackSubjectLabel(k: string): string {
  return k.replace(/_/g, ' ');
}

export const SimulationStage2D: React.FC<SimulationStage2DProps> = ({
  sim,
  params,
  playing,
  speedMult,
  zoomScale,
  panOffset,
  labelsOn,
  onPanChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef(0);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number } | null>(null);

  const rendererKey = sim.rendererKey || sim.simPreset || 'solenoid';

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (playing) {
        phaseRef.current += 0.025 * speedMult;
      }
      const t = phaseRef.current;
      const w = canvas.width;
      const h = canvas.height;
      const cx = w / 2;
      const cy = h / 2;
      const pv = (k: string, d: number) => (Number.isFinite(params[k]) ? params[k] : d);

      // Scientific coordinate canvas backdrop
      ctx.fillStyle = '#070D19';
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      ctx.translate(cx + panOffset.x, cy + panOffset.y);
      ctx.scale(zoomScale, zoomScale);

      // Clean minor coordinate grid
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.10)';
      ctx.lineWidth = 1;
      for (let gx = -380; gx <= 380; gx += 32) {
        ctx.beginPath();
        ctx.moveTo(gx, -220);
        ctx.lineTo(gx, 220);
        ctx.stroke();
      }
      for (let gy = -220; gy <= 220; gy += 32) {
        ctx.beginPath();
        ctx.moveTo(-380, gy);
        ctx.lineTo(380, gy);
        ctx.stroke();
      }

      if (rendererKey === 'projectile') {
        const u = pv('velocity', 28);
        const th = (pv('angle', 45) * Math.PI) / 180;
        const g = pv('gravity', 9.8);
        const T = (2 * u * Math.sin(th)) / g;
        const scale = 2.1;
        // Ground
        ctx.strokeStyle = '#64748B';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-300, 130);
        ctx.lineTo(300, 130);
        ctx.stroke();

        // Parabolic curve
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let s = 0; s <= 50; s++) {
          const tau = (s / 50) * T;
          const x = -240 + u * Math.cos(th) * tau * scale;
          const y = 130 - (u * Math.sin(th) * tau - 0.5 * g * tau * tau) * scale;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Moving projectile ball
        const curTau = ((t * 0.9) % Math.max(0.5, T));
        const bx = -240 + u * Math.cos(th) * curTau * scale;
        const by = 130 - (u * Math.sin(th) * curTau - 0.5 * g * curTau * curTau) * scale;
        ctx.fillStyle = '#38BDF8';
        ctx.beginPath();
        ctx.arc(bx, by, 9, 0, Math.PI * 2);
        ctx.fill();
        if (labelsOn) {
          ctx.fillStyle = '#E2E8F0';
          ctx.font = 'bold 12px monospace';
          ctx.fillText(`v₀=${u} m/s · θ=${pv('angle', 45)}°`, -240, -140);
        }
      } else if (rendererKey === 'optics_lens' || rendererKey === 'eye_accommodation') {
        const f = rendererKey === 'eye_accommodation' ? 140 / (1 + pv('specPower', 0) * 0.15) : pv('focal', 14) * 5;
        const uDist = rendererKey === 'eye_accommodation' ? pv('objDistCm', 80) * 1.4 : pv('objDist', 26) * 5;
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-320, 0);
        ctx.lineTo(320, 0);
        ctx.stroke();

        // Convex lens
        ctx.strokeStyle = '#38BDF8';
        ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 110, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Focus points
        [-f, f].forEach((fx) => {
          ctx.fillStyle = '#F59E0B';
          ctx.beginPath();
          ctx.arc(fx, 0, 4, 0, Math.PI * 2);
          ctx.fill();
        });

        // Object arrow
        const objX = -Math.min(270, uDist);
        const objH = 65;
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(objX, 0);
        ctx.lineTo(objX, -objH);
        ctx.stroke();

        const denom = 1 / f - 1 / uDist;
        const vX = Math.abs(denom) < 1e-4 ? 290 : Math.max(-290, Math.min(290, 1 / denom));
        const imgH = objH * (-vX / uDist);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(objX, -objH);
        ctx.lineTo(0, -objH);
        ctx.lineTo(vX, -imgH);
        ctx.moveTo(objX, -objH);
        ctx.lineTo(vX, -imgH);
        ctx.stroke();

        ctx.strokeStyle = '#FB7185';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(vX, 0);
        ctx.lineTo(vX, -imgH);
        ctx.stroke();
      } else if (rendererKey === 'pendulum') {
        const L = pv('length', 1.0);
        const g = pv('gravity', 9.8);
        const amp = (pv('amp', 16) * Math.PI) / 180;
        const omega = Math.sqrt(g / L);
        const theta = amp * Math.cos(t * omega);
        const pxLen = 85 * L + 35;
        const bx = Math.sin(theta) * pxLen;
        const by = -130 + Math.cos(theta) * pxLen;

        ctx.fillStyle = '#94A3B8';
        ctx.fillRect(-50, -135, 100, 8);
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(0, -130);
        ctx.lineTo(bx, by);
        ctx.stroke();

        ctx.fillStyle = '#F59E0B';
        ctx.beginPath();
        ctx.arc(bx, by, 18, 0, Math.PI * 2);
        ctx.fill();
      } else if (rendererKey === 'standing_wave' || rendererKey === 'double_slit' || rendererKey === 'action_potential') {
        ctx.strokeStyle = '#334155';
        ctx.beginPath();
        ctx.moveTo(-300, 0);
        ctx.lineTo(300, 0);
        ctx.stroke();

        ctx.strokeStyle = rendererKey === 'action_potential' ? '#34D399' : '#38BDF8';
        ctx.lineWidth = 3;
        ctx.beginPath();
        const n = rendererKey === 'standing_wave' ? pv('harmonic', 3) : rendererKey === 'double_slit' ? (pv('wavelength', 550) / 110) : 2;
        for (let x = -280; x <= 280; x += 4) {
          let y = 0;
          if (rendererKey === 'standing_wave') {
            const norm = (x + 280) / 560;
            y = -85 * Math.sin(n * Math.PI * norm) * Math.cos(t * 2.4);
          } else if (rendererKey === 'action_potential') {
            const stim = pv('stimulus', 25);
            const u = ((x + 280 - ((t * 95) % 560) + 560) % 560) - 280;
            const d = Math.abs(u);
            y = stim >= 15 ? (d < 45 ? -105 * Math.exp(-(d * d) / 400) + 32 : 35) : 35 - stim * 0.5 * Math.exp(-(d * d) / 500);
          } else {
            const dSep = pv('slitSep', 0.5);
            y = -75 * Math.cos((x / (18 + 20 / dSep))) * Math.cos(t * 2);
          }
          if (x === -280) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else if (rendererKey === 'heart_ecg') {
        const hr = pv('hr', 75);
        // Animated heart chambers + ECG trace below
        const beat = Math.sin(t * (hr / 45) * 2.2);
        const s = 1 + 0.08 * Math.max(0, beat);
        ctx.save();
        ctx.scale(s, s);
        ctx.fillStyle = '#DC2626';
        ctx.beginPath();
        ctx.arc(-28, -50, 32, 0, Math.PI * 2);
        ctx.arc(28, -50, 32, 0, Math.PI * 2);
        ctx.lineTo(0, 20);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#2563EB';
        ctx.beginPath();
        ctx.arc(-26, -55, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // ECG wave strip
        ctx.strokeStyle = '#34D399';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let x = -280; x <= 280; x += 3) {
          const cycle = ((x + t * (hr * 0.8)) % 120 + 120) % 120;
          let y = 110;
          if (cycle > 20 && cycle < 32) y -= 12 * Math.sin(((cycle - 20) / 12) * Math.PI);
          else if (cycle >= 42 && cycle < 47) y += 10;
          else if (cycle >= 47 && cycle < 55) y -= 58;
          else if (cycle >= 55 && cycle < 61) y += 16;
          else if (cycle > 76 && cycle < 96) y -= 18 * Math.sin(((cycle - 76) / 20) * Math.PI);
          if (x === -280) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else if (
        rendererKey === 'quadratic_graph' ||
        rendererKey === 'derivative_tangent' ||
        rendererKey === 'riemann_integral' ||
        rendererKey === 'normal_dist' ||
        rendererKey === 'conics' ||
        rendererKey === 'bohr_effect' ||
        rendererKey === 'titration' ||
        rendererKey === 'pv_thermo' ||
        rendererKey === 'linear_prog' ||
        rendererKey === 'enzyme_kinetics' ||
        rendererKey === 'population_cycle' ||
        rendererKey === 'activation_energy' ||
        rendererKey === 'rc_circuit' ||
        rendererKey === 'photosynthesis'
      ) {
        // High-precision Coordinate Plotter
        ctx.strokeStyle = '#64748B';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-300, 110);
        ctx.lineTo(300, 110);
        ctx.moveTo(0, -150);
        ctx.lineTo(0, 150);
        ctx.stroke();

        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 3;
        ctx.beginPath();
        const a = pv('a', 1);
        const b = pv('b', -2);
        const c = pv('c', -3);
        const mu = pv('mu', 0);
        const sig = pv('sigma', 1.0);
        for (let px = -260; px <= 260; px += 4) {
          const x = px / 45;
          let yVal = 0;
          if (rendererKey === 'quadratic_graph') yVal = a * x * x + b * x + c;
          else if (rendererKey === 'derivative_tangent') yVal = 0.25 * x * x * x - x;
          else if (rendererKey === 'riemann_integral') yVal = 0.25 * x * x + 1;
          else if (rendererKey === 'normal_dist') yVal = (1 / (sig * Math.sqrt(2 * Math.PI))) * Math.exp(-0.5 * ((x - mu) / sig) ** 2) * 8;
          else if (rendererKey === 'titration') {
            const vb = (px + 260) / 10.4;
            yVal = vb < 25 ? 1 + (vb / 25) * 2.5 : vb < 26.5 ? 7 : 11.2 + ((vb - 26) / 25) * 1.4;
            yVal = (yVal - 7) * 0.6;
          } else if (rendererKey === 'bohr_effect') {
            const ph = pv('ph', 7.4);
            const pO2 = Math.max(0.1, (px + 260) / 5.2);
            const p50 = 26.8 + (7.4 - ph) * 28;
            yVal = (pO2 ** 2.7 / (pO2 ** 2.7 + p50 ** 2.7)) * 5 - 1.5;
          } else if (rendererKey === 'rc_circuit') {
            const tau = pv('resK', 10) * pv('capUf', 100) * 1e-3;
            const u = Math.max(0, (px + 260) / 90);
            yVal = 4 * (1 - Math.exp(-u / Math.max(0.2, tau)));
          } else {
            yVal = 2.6 * Math.sin(x * 1.2 + t * 0.4) + 1.2;
          }
          const py = 110 - yVal * 26;
          if (px === -260) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Riemann Bars overlay
        if (rendererKey === 'riemann_integral') {
          const N = Math.max(4, pv('rects', 10));
          const upper = pv('upperB', 4);
          const dxPx = (upper * 45) / N;
          ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 1;
          for (let i = 0; i < N; i++) {
            const xm = ((i + 0.5) * upper) / N;
            const hPx = (0.25 * xm * xm + 1) * 26;
            ctx.fillRect(i * dxPx, 110 - hPx, dxPx, hPx);
            ctx.strokeRect(i * dxPx, 110 - hPx, dxPx, hPx);
          }
        }
        // Conic ellipse
        if (rendererKey === 'conics') {
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(0, 0, pv('semiA', 6) * 24, pv('semiB', 3.5) * 24, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (rendererKey === 'unit_circle' || rendererKey === 'circular_orbit' || rendererKey === 'argand_plane') {
        const deg = rendererKey === 'unit_circle' ? pv('thetaDeg', 45) : rendererKey === 'argand_plane' ? pv('argDeg', 45) : ((t * 50) % 360);
        const rad = (deg * Math.PI) / 180;
        const R = rendererKey === 'argand_plane' ? pv('modR', 1.2) * 75 : 95;
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(-110, 0, R, 0, Math.PI * 2);
        ctx.stroke();
        const px = -110 + Math.cos(rad) * R;
        const py = -Math.sin(rad) * R;
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-110, 0);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.fillStyle = '#F59E0B';
        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.fill();

        // Projected sine wave on the right
        ctx.strokeStyle = '#34D399';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let sx = 40; sx <= 290; sx += 4) {
          const sy = -Math.sin(rad + (sx - 40) / 35) * R;
          if (sx === 40) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      } else if (rendererKey === 'matrix_transform') {
        const a = pv('m11', 1.5);
        const b = pv('m12', 0.5);
        const d = pv('m22', 1.0);
        const s = 70;
        ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(a * s, -0.2 * s);
        ctx.lineTo((a + b) * s, -(0.2 + d) * s);
        ctx.lineTo(b * s, -d * s);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (rendererKey === 'gas_kinetics' || rendererKey === 'equilibrium') {
        const tempK = pv('tempK', 300);
        const count = Math.min(48, pv('particles', 24));
        ctx.strokeStyle = '#64748B';
        ctx.lineWidth = 3;
        ctx.strokeRect(-180, -130, 360, 260);
        const spd = Math.sqrt(tempK / 250);
        for (let i = 0; i < count; i++) {
          const gx = Math.sin(t * spd * (1 + (i % 5) * 0.2) + i * 1.7) * 160;
          const gy = Math.cos(t * spd * (1 + (i % 3) * 0.3) + i * 2.3) * 110;
          ctx.fillStyle = i % 3 === 0 ? '#F59E0B' : '#38BDF8';
          ctx.beginPath();
          ctx.arc(gx, gy, 7, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (rendererKey === 'vector_ops' || rendererKey === 'ohms_circuit' || rendererKey === 'faraday_coil' || rendererKey === 'snell_prism' || rendererKey === 'inclined_plane' || rendererKey === 'electrochem' || rendererKey === 'distillation' || rendererKey === 'periodic_trends' || rendererKey === 'hydrocarbon' || rendererKey === 'xylem_phloem' || rendererKey === 'nephron' || rendererKey === 'mitosis' || rendererKey === 'mendel_cross' || rendererKey === 'alveoli' || rendererKey === 'stomata' || rendererKey === 'reflex_arc' || rendererKey === 'respiration_atp' || rendererKey === 'prob_tree' || rendererKey === 'circle_theorem') {
        // Domain-specific clean parametric diagram for every SVG/2D interactive module
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 2.5;
        if (rendererKey === 'circle_theorem') {
          const arcRad = (pv('arcDeg', 180) * Math.PI) / 180;
          const vRad = (pv('vertexDeg', 75) * Math.PI) / 180 + Math.PI / 2;
          const R = 110;
          ctx.beginPath();
          ctx.arc(0, 0, R, 0, Math.PI * 2);
          ctx.stroke();
          const ax = -Math.sin(arcRad / 2) * R;
          const ay = Math.cos(arcRad / 2) * R;
          const bx = Math.sin(arcRad / 2) * R;
          const by = Math.cos(arcRad / 2) * R;
          const px = Math.cos(vRad) * R;
          const py = -Math.sin(vRad) * R;
          ctx.strokeStyle = '#F59E0B';
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(0, 0);
          ctx.lineTo(bx, by);
          ctx.stroke();
          ctx.strokeStyle = '#34D399';
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(px, py);
          ctx.lineTo(bx, by);
          ctx.stroke();
        } else if (rendererKey === 'inclined_plane') {
          const ang = (pv('incline', 30) * Math.PI) / 180;
          const base = 240;
          const hRamp = Math.tan(ang) * base;
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.beginPath();
          ctx.moveTo(-120, 120);
          ctx.lineTo(120, 120);
          ctx.lineTo(120, 120 - Math.min(220, hRamp));
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.save();
          ctx.translate(0, 120 - Math.min(220, hRamp) / 2);
          ctx.rotate(-ang);
          ctx.fillStyle = '#F59E0B';
          ctx.fillRect(-24, -24, 48, 24);
          ctx.restore();
        } else if (rendererKey === 'vector_ops') {
          const A = pv('magA', 6) * 20;
          const B = pv('magB', 5) * 20;
          const th = (pv('angleDeg', 60) * Math.PI) / 180;
          const bx = Math.cos(th) * B;
          const by = -Math.sin(th) * B;
          ctx.strokeStyle = '#38BDF8';
          ctx.beginPath();
          ctx.moveTo(-100, 60);
          ctx.lineTo(-100 + A, 60);
          ctx.moveTo(-100, 60);
          ctx.lineTo(-100 + bx, 60 + by);
          ctx.stroke();
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(-100, 60);
          ctx.lineTo(-100 + A + bx, 60 + by);
          ctx.stroke();
        } else {
          // Animated node-and-flux scientific schematic tailored by parameters
          const val1 = Number(Object.values(params)[0] ?? 50);
          const pulse = (Math.sin(t * 2) + 1) / 2;
          ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
          ctx.strokeStyle = '#38BDF8';
          ctx.beginPath();
          ctx.roundRect(-210, -110, 420, 220, 16);
          ctx.fill();
          ctx.stroke();

          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 4;
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const x = -160 + i * 64;
            const y = Math.sin(t * 2 + i * 0.9) * (18 + Math.min(55, val1 * 0.4));
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
            ctx.fillStyle = i % 2 === 0 ? '#34D399' : '#F59E0B';
            ctx.fillRect(x - 6, y - 6, 12, 12);
          }
          ctx.stroke();
          ctx.fillStyle = `rgba(52, 211, 153, ${0.4 + pulse * 0.5})`;
          ctx.beginPath();
          ctx.arc(0, 0, 14 + pulse * 10, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Fallback 2D representation for 3D molecular / cell / solenoid presets when user toggles 2D mode
        ctx.strokeStyle = '#60A5FA';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 88, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#F59E0B';
        ctx.beginPath();
        ctx.arc(Math.cos(t) * 88, Math.sin(t) * 88, 14, 0, Math.PI * 2);
        ctx.fill();
      }

      if (labelsOn) {
        ctx.fillStyle = '#CBD5E1';
        ctx.font = 'bold 12px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(sim.formula, 0, 172);
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [rendererKey, sim.formula, params, playing, speedMult, zoomScale, panOffset, labelsOn]);

  return (
    <canvas
      ref={canvasRef}
      width={760}
      height={440}
      onMouseDown={(e) => {
        dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, origX: panOffset.x, origY: panOffset.y };
      }}
      onMouseMove={(e) => {
        if (!dragRef.current?.active || !onPanChange) return;
        onPanChange({
          x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
          y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
        });
      }}
      onMouseUp={() => {
        if (dragRef.current) dragRef.current.active = false;
      }}
      onMouseLeave={() => {
        if (dragRef.current) dragRef.current.active = false;
      }}
      className="w-full h-full cursor-grab active:cursor-grabbing"
    />
  );
};
