import { useEffect, useRef } from 'react';
import { palette } from './orb-colors';
import { GradientOrb } from './gradient-orb';

/**
 * A living sphere for the patient picker: a WebGL shader paints slowly flowing, marbled colour (domain-warped
 * noise, after Inigo Quilez) on a lit ball with fine film grain, in the patient's four colours. Without WebGL it
 * falls back to the CSS GradientOrb. Animation stops while the tab is hidden and for reduced motion.
 */
const VERT = `
attribute vec2 a;
varying vec2 vUv;
void main() { vUv = a; gl_Position = vec4(a, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform float uSeed;
uniform float uPx;
uniform vec3 uC1, uC2, uC3, uC4;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 3; i++) { v += a * noise(p); p = m * p; a *= 0.5; }
  return v;
}

void main() {
  vec2 uv = vUv;
  float r = length(uv);
  float edge = smoothstep(1.0, 1.0 - 2.5 * uPx, r);
  if (edge <= 0.0) { gl_FragColor = vec4(0.0); return; }

  // The texture wraps round a ball: stretch it towards the rim.
  float z = sqrt(max(0.0, 1.0 - r * r));
  vec2 p = uv / (0.6 + 0.4 * z) * 0.55 + vec2(uSeed * 7.31, uSeed * 3.17);
  float t = uTime * 0.06;

  vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t));
  vec2 w = vec2(fbm(p + 2.4 * q + vec2(1.7, 9.2) + 0.8 * t), fbm(p + 2.4 * q + vec2(8.3, 2.8) - 0.6 * t));
  float f = fbm(p + 2.2 * w);

  vec3 col = mix(uC2, uC1, smoothstep(0.3, 0.75, f));
  col = mix(col, uC3, smoothstep(0.55, 1.0, length(q)) * 0.9);
  col = mix(col, uC4, smoothstep(0.5, 0.8, w.x) * 0.8);
  col = mix(col, uC1, smoothstep(0.45, 0.7, w.y * f * 1.4) * 0.45);

  // Soft light from the upper left, a little shade towards the lower right rim.
  vec3 n = vec3(uv.x, uv.y, z);
  float light = dot(n, normalize(vec3(-0.45, 0.55, 0.7)));
  col *= 0.86 + 0.2 * light;
  col = mix(col, col * 0.82, smoothstep(0.75, 1.0, r) * 0.6);

  // Film grain
  col += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) * 0.045;

  gl_FragColor = vec4(col * edge, edge);
}
`;

function hex(c: string): [number, number, number] {
  const v = parseInt(c.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
  return s;
}

export function TextureOrb({ caseId, className = '' }: { caseId?: string | null; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const failed = useRef(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) {
      failed.current = true;
      canvas.style.display = 'none';
      return;
    }
    let prog: WebGLProgram;
    try {
      prog = gl.createProgram()!;
      gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      gl.useProgram(prog);
    } catch {
      canvas.style.display = 'none';
      return;
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const u = (n: string) => gl.getUniformLocation(prog, n);
    const [c1, c2, c3, c4] = palette(caseId).blobs.map(hex);
    gl.uniform3fv(u('uC1'), c1!);
    gl.uniform3fv(u('uC2'), c2!);
    gl.uniform3fv(u('uC3'), c3!);
    gl.uniform3fv(u('uC4'), c4!);
    let seed = 0;
    for (const ch of caseId ?? '') seed = (seed * 31 + ch.charCodeAt(0)) % 1000;
    gl.uniform1f(u('uSeed'), seed / 1000);
    const uTime = u('uTime');
    const uPx = u('uPx');

    const size = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(8, Math.round(canvas.clientWidth * dpr));
      if (canvas.width !== w) {
        canvas.width = w;
        canvas.height = w;
        gl.viewport(0, 0, w, w);
        gl.uniform1f(uPx, 2 / w);
      }
    };
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t0 = performance.now() - seed * 40;
    let raf = 0;
    const draw = (now: number) => {
      size();
      gl.uniform1f(uTime, (now - t0) / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (!still && !document.hidden) raf = requestAnimationFrame(draw);
    };
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) raf = requestAnimationFrame(draw);
    };
    document.addEventListener('visibilitychange', onVis);
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis);
      // Free the GPU context only once the canvas has really left the page (React's dev double run reuses it).
      setTimeout(() => {
        if (!canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext();
      }, 0);
    };
  }, [caseId]);

  return (
    <span className={`torb ${className}`} aria-hidden="true">
      <GradientOrb caseId={caseId} className="torb-fallback" />
      <canvas ref={ref} />
    </span>
  );
}
