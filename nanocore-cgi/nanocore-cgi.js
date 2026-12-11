/* NANOCORE — Orbital Arrival
 * Pure-code cinematic CGI renderer. WebGL2 + GLSL ES 3.00.
 * All geometry, materials, lighting, camera paths and post-processing
 * are generated mathematically at runtime. No external assets.
 */
(function () {
  "use strict";

  const canvas = document.getElementById("stage");
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    alpha: false,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: true,
  });

  if (!gl) {
    document.getElementById("readout").textContent = "WebGL2 unavailable.";
    return;
  }

  // ---------------------------------------------------------------- helpers
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  function mat4Identity() {
    return new Float32Array([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ]);
  }

  function mat4Multiply(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = sum;
      }
    }
    return o;
  }

  function mat4Perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY / 2);
    const o = new Float32Array(16);
    o[0] = f / aspect;
    o[5] = f;
    o[10] = (far + near) / (near - far);
    o[11] = -1;
    o[14] = (2 * far * near) / (near - far);
    return o;
  }

  function mat4LookAt(eye, target, up) {
    const z = norm3(sub3(eye, target));
    const x = norm3(cross3(up, z));
    const y = cross3(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1,
    ]);
  }

  function mat4RotationX(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  }

  function mat4RotationY(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  }

  function mat4RotationZ(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  function mat4Translation(x, y, z) {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  }

  function mat4Scale(x, y, z) {
    return new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
  }

  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm3 = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };

  function catmullRom(points, t) {
    const n = points.length - 1;
    const f = t * n;
    const i = Math.floor(f);
    const u = f - i;
    const p = (k) => points[clamp(k, 0, n)];
    const a = p(i - 1), b = p(i), c = p(i + 1), d = p(i + 2);
    const out = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      out[k] =
        0.5 *
        ((2 * b[k]) +
          (-a[k] + c[k]) * u +
          (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u +
          (-a[k] + 3 * b[k] - 3 * c[k] + d[k]) * u * u * u);
    }
    return out;
  }

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function program(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p));
    }
    return p;
  }

  // ------------------------------------------------------------- shaders
  const SKY_VS = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const SKY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform vec3 uForward, uRight, uUp;
uniform float uTanFov, uAspect;
uniform float uTime;
float hash21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float starLayer(vec2 p, float scale, float density){
  vec2 id=floor(p*scale); vec2 g=fract(p*scale)-0.5;
  float h=hash21(id);
  float star=step(0.998 - density, h);
  float tw=0.65+0.35*sin(uTime*(0.4+h*2.0)+h*40.0);
  float d=length(g);
  return star * smoothstep(0.045,0.0,d) * tw;
}
void main(){
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 dir = normalize(uForward + ndc.x*uTanFov*uAspect*uRight + ndc.y*uTanFov*uUp);
  vec3 deep = mix(vec3(0.016,0.028,0.047), vec3(0.02,0.05,0.09), clamp(dir.y*0.5+0.5,0.0,1.0));
  vec3 nebula = vec3(0.0);
  nebula += vec3(0.05,0.09,0.16)*exp(-dot(dir-vec3(0.75,0.16,0.64),dir-vec3(0.75,0.16,0.64))*7.0);
  nebula += vec3(0.03,0.07,0.14)*exp(-dot(dir-vec3(-0.62,-0.05,0.79),dir-vec3(-0.62,-0.05,0.79))*9.0);
  vec3 col = deep + nebula;
  float s = starLayer(dir.xy, 24.0, 0.995);
  s += starLayer(dir.xz, 18.0, 0.992);
  s += starLayer(dir.yz, 13.0, 0.996);
  col += vec3(0.75,0.9,1.0) * s * 0.7;
  outColor = vec4(col, 1.0);
}`;

  const SCENE_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uProj, uView, uModel;
uniform mat3 uNormalMat;
out vec3 vWorldPos;
out vec3 vNormal;
void main(){
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorldPos = world.xyz;
  vNormal = normalize(uNormalMat * aNormal);
  gl_Position = uProj * uView * world;
}`;

  const SCENE_FS = `#version 300 es
precision highp float;
in vec3 vWorldPos;
in vec3 vNormal;
out vec4 outColor;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uCorePos;
uniform vec3 uCoreColor;
uniform vec3 uBaseColor;
uniform float uMetal;
uniform float uRough;
uniform float uEmissive;
uniform float uCoreStrength;
const float PI=3.141592653589793;
float sat(float x){return clamp(x,0.0,1.0);}
float ggx(float ndoth, float rough){
  float a=rough*rough; float a2=a*a;
  float d=ndoth*ndoth*(a2-1.0)+1.0;
  return a2/(PI*d*d);
}
float smith(float ndotv, float ndotl, float rough){
  float k=(rough+1.0)*(rough+1.0)/8.0;
  return (ndotv/(ndotv*(1.0-k)+k))*(ndotl/(ndotl*(1.0-k)+k));
}
vec3 fresnel(vec3 f0, float vh){
  return f0 + (1.0-f0)*pow(clamp(1.0-vh,0.0,1.0),5.0);
}
void main(){
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(-uLightDir);
  vec3 H = normalize(V+L);
  float ndotl = max(dot(N,L),0.0);
  float ndotv = max(dot(N,V),0.001);
  vec3 f0 = mix(vec3(0.04), uBaseColor, uMetal);
  vec3 F = fresnel(f0, max(dot(V,H),0.0));
  vec3 diffuse = uBaseColor*(1.0-uMetal)/PI;
  vec3 direct = (diffuse + F*ggx(max(dot(N,H),0.001),uRough)*smith(ndotv,ndotl,uRough)) * uLightColor * ndotl;
  vec3 toCore = uCorePos - vWorldPos;
  float coreDist = max(length(toCore), 0.001);
  float coreAtten = uCoreStrength / (1.0 + coreDist*coreDist*0.0018);
  vec3 coreL = normalize(toCore);
  float coreNdot = max(dot(N,coreL),0.0);
  vec3 coreSpec = fresnel(f0, dot(V,normalize(V+coreL))) * pow(max(dot(N,normalize(V+coreL)),0.0), 32.0);
  vec3 rim = vec3(0.30,0.72,1.0) * pow(1.0-ndotv, 3.0) * 0.5;
  vec3 color = direct + (uBaseColor*coreNdot + coreSpec) * uCoreColor * coreAtten + rim + uBaseColor*uEmissive;
  outColor = vec4(color, 1.0);
}`;

  const PLANET_VS = SCENE_VS;
  const PLANET_FS = `#version 300 es
precision highp float;
in vec3 vWorldPos;
in vec3 vNormal;
out vec4 outColor;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform float uTime;
uniform vec3 uPlanetCenter;
uniform float uRadius;
float hash(vec3 p){ p=fract(p*0.3183099+vec3(0.71,0.13,0.47)); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float noise(vec3 p){
  vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float n000=hash(i), n100=hash(i+vec3(1,0,0)), n010=hash(i+vec3(0,1,0)), n110=hash(i+vec3(1,1,0));
  float n001=hash(i+vec3(0,0,1)), n101=hash(i+vec3(1,0,1)), n011=hash(i+vec3(0,1,1)), n111=hash(i+vec3(1,1,1));
  return mix(mix(mix(n000,n100,f.x),mix(n010,n110,f.x),f.y),mix(mix(n001,n101,f.x),mix(n011,n111,f.x),f.y),f.z);
}
float fbm(vec3 p){
  float a=0.5, s=0.0;
  for(int i=0;i<6;i++){ s+=a*noise(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.55; }
  return s;
}
float sphere(vec3 ro, vec3 rd, out vec3 n){
  vec3 oc=ro-uPlanetCenter; float b=dot(oc,rd); float c=dot(oc,oc)-uRadius*uRadius;
  float h=b*b-c; if(h<0.0) return -1.0; float t=-b-sqrt(h); n=normalize(oc+rd*t); return t;
}
void main(){
  vec3 ro=uCamPos, rd=normalize(vWorldPos-uCamPos), n;
  float t=sphere(ro,rd,n); if(t<0.0){ outColor=vec4(0.0); return; }
  vec3 pos=ro+rd*t;
  vec3 uv = n;
  float continents = fbm(uv*3.1 + vec3(4.0));
  float detail = fbm(uv*9.0 + vec3(1.3,4.2,7.5));
  float land = smoothstep(0.48,0.56, continents*0.7 + detail*0.3);
  vec3 ocean = vec3(0.035,0.13,0.22);
  vec3 landCol = mix(vec3(0.13,0.22,0.2), vec3(0.35,0.36,0.28), detail);
  vec3 albedo = mix(ocean, landCol, land);
  vec3 N = normalize(n + (vec3(detail,continents,detail)-0.5)*0.02);
  vec3 V = normalize(uCamPos-pos);
  vec3 L = normalize(-uLightDir);
  float ndotl=max(dot(N,L),0.0);
  vec3 col = albedo * (0.12 + uLightColor*ndotl*1.35);
  float fres = pow(1.0-max(dot(N,V),0.0),3.0);
  col += vec3(0.2,0.52,1.0) * fres * 0.8;
  // atmosphere cloud shell
  vec3 cn;
  float ct=sphere(ro,rd,cn);
  float cloud = smoothstep(0.35,0.6, fbm(cn*4.0+uTime*0.002));
  col = mix(col, col+vec3(0.35), cloud*0.25);
  outColor = vec4(col,1.0);
}`;

  const POST_VS = SKY_VS;
  const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor; uniform sampler2D uTex; uniform float uThreshold;
void main(){ vec3 c=texture(uTex,vUv).rgb; float l=dot(c,vec3(0.299,0.587,0.114)); outColor=vec4(c*smoothstep(uThreshold,uThreshold+0.5,l),1.0); }`;

  const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor; uniform sampler2D uTex; uniform vec2 uDir;
void main(){
  vec3 acc=vec3(0); float w=0.0;
  for(int i=-6;i<=6;i++){
    float x=float(i); float wt=exp(-x*x*0.24);
    acc+=texture(uTex,vUv+uDir*x).rgb*wt; w+=wt;
  }
  outColor=vec4(acc/w,1.0);
}`;

  const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform sampler2D uScene; uniform sampler2D uBloom; uniform float uBloomStrength; uniform float uExposure;
vec3 aces(vec3 x){
  return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);
}
void main(){
  vec3 c=texture(uScene,vUv).rgb;
  vec3 b=texture(uBloom,vUv).rgb;
  c += b*uBloomStrength;
  c = aces(c*uExposure);
  c = pow(c, vec3(1.0/2.2));
  outColor=vec4(c,1.0);
}`;

  // ------------------------------------------------------------ programs
  const skyProgram = program(SKY_VS, SKY_FS);
  const sceneProgram = program(SCENE_VS, SCENE_FS);
  const planetProgram = program(PLANET_VS, PLANET_FS);
  const brightProgram = program(POST_VS, BRIGHT_FS);
  const blurProgram = program(POST_VS, BLUR_FS);
  const compositeProgram = program(POST_VS, COMPOSITE_FS);

  function createQuad() {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return vao;
  }
  const quadVao = createQuad();

  function uploadMesh(positions, normals, indices) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const pbuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pbuf);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const nbuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nbuf);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    const ibuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: indices.length };
  }

  function boxGeometry(sx, sy, sz) {
    const x = sx / 2, y = sy / 2, z = sz / 2;
    const p = [
      [-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z],
      [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z],
    ];
    const n = [
      [0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 1, 0],
    ];
    const faces = [
      [0, 1, 2, 0, 2, 3, 0], [1, 5, 6, 1, 6, 2, 1], [5, 4, 7, 5, 7, 6, 2],
      [4, 0, 3, 4, 3, 7, 3], [3, 2, 6, 3, 6, 7, 5], [4, 5, 1, 4, 1, 0, 4],
    ];
    const pos = [], nrm = [], idx = [];
    let base = 0;
    for (const f of faces) {
      for (let i = 0; i < 4; i++) {
        pos.push(...p[f[i]]);
        nrm.push(...n[f[6]]);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      base += 4;
    }
    return uploadMesh(new Float32Array(pos), new Float32Array(nrm), new Uint32Array(idx));
  }

  function cylinderGeometry(radius, length, segments) {
    const pos = [], nrm = [], idx = [];
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const x = Math.cos(a) * radius, y = Math.sin(a) * radius;
      pos.push(x, y, -length / 2);
      nrm.push(Math.cos(a), Math.sin(a), 0);
      pos.push(x, y, length / 2);
      nrm.push(Math.cos(a), Math.sin(a), 0);
    }
    for (let i = 0; i < segments; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, b, c, b, d, c);
    }
    return uploadMesh(new Float32Array(pos), new Float32Array(nrm), new Uint32Array(idx));
  }

  function sphereGeometry(radius, lat, lon) {
    const pos = [], nrm = [], idx = [];
    for (let y = 0; y <= lat; y++) {
      const v = y / lat, theta = v * Math.PI;
      for (let x = 0; x <= lon; x++) {
        const u = x / lon, phi = u * Math.PI * 2;
        const nx = Math.sin(theta) * Math.cos(phi);
        const ny = Math.cos(theta);
        const nz = Math.sin(theta) * Math.sin(phi);
        pos.push(nx * radius, ny * radius, nz * radius);
        nrm.push(nx, ny, nz);
      }
    }
    for (let y = 0; y < lat; y++) {
      for (let x = 0; x < lon; x++) {
        const a = y * (lon + 1) + x, b = a + lon + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return uploadMesh(new Float32Array(pos), new Float32Array(nrm), new Uint32Array(idx));
  }

  // ------------------------------------------------------------ geometry
  const R = 56; // outer hex radius in meters
  const ringSpacing = 7;
  const coreRadius = 9;
  const coreLength = 18;
  const box = boxGeometry(1, 1, 1);
  const cylinder = cylinderGeometry(1, 1, 48);
  const planet = sphereGeometry(55, 96, 128);

  const hexOuter = [];
  const hexInner = [];
  const struts = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    hexOuter.push([Math.cos(a) * R, Math.sin(a) * R, 0]);
    hexInner.push([Math.cos(a) * (R - 9), Math.sin(a) * (R - 9), 0]);
  }
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const x = Math.cos(a) * R, y = Math.sin(a) * R;
    struts.push([x * 0.52, y * 0.52, 0]);
  }

  const world = [];
  function add(model, pos, scale, rot, color, metal, rough, emissive = 0) {
    world.push({
      mesh: model,
      pos,
      scale,
      rot,
      color,
      metal,
      rough,
      emissive,
    });
  }

  function addBeam(p0, p1, size, color, metal, rough) {
    const cx = (p0[0] + p1[0]) / 2, cy = (p0[1] + p1[1]) / 2, cz = (p0[2] + p1[2]) / 2;
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
    add(box, [cx, cy, cz], [len, size, size], [0, 0, ang], color, metal, rough);
  }

  // Two parallel hex frames.
  for (const z of [ringSpacing / 2, -ringSpacing / 2]) {
    for (let i = 0; i < 6; i++) {
      const a = hexOuter[i], b = hexOuter[(i + 1) % 6];
      addBeam([a[0], a[1], z], [b[0], b[1], z], 3.2, [0.16, 0.21, 0.27], 0.85, 0.38);
      const c = hexInner[i], d = hexInner[(i + 1) % 6];
      addBeam([c[0], c[1], z], [d[0], d[1], z], 2.0, [0.2, 0.27, 0.34], 0.8, 0.42);
    }
  }
  // Front/back connecting ribs.
  for (let i = 0; i < 6; i++) {
    const p = hexOuter[i];
    add(box, [p[0], p[1], 0], [1.8, 1.8, ringSpacing], [0, 0, 0], [0.14, 0.19, 0.24], 0.9, 0.3);
    const q = hexInner[i];
    add(box, [q[0], q[1], 0], [1.1, 1.1, ringSpacing], [0, 0, 0], [0.18, 0.24, 0.3], 0.85, 0.4);
  }
  // Central core and rotating rings.
  add(cylinder, [0, 0, 0], [coreRadius, coreRadius, coreLength], [Math.PI / 2, 0, 0], [0.13, 0.17, 0.21], 0.9, 0.32);
  for (let i = 0; i < 4; i++) {
    add(cylinder, [0, 0, -coreLength / 2 + 1.2 + i * 4.2], [coreRadius + 1.6, coreRadius + 1.6, 0.6], [Math.PI / 2, 0, 0], [0.22, 0.28, 0.34], 0.82, 0.4);
  }
  // Six support arms.
  for (const p of struts) {
    addBeam([0, 0, 0], p, 2.2, [0.18, 0.24, 0.31], 0.85, 0.36);
  }
  // Solar arrays along +X side.
  for (let i = 0; i < 4; i++) {
    const y = -34 + i * 16;
    add(box, [R + 13, y, 0], [18, 9, 0.8], [0, 0, 0.12], [0.06, 0.12, 0.2], 0.5, 0.5, 0.04);
    add(box, [R + 8, y, 0], [1.4, 1.4, 12], [0, 0, 0], [0.2, 0.26, 0.33], 0.85, 0.36);
  }
  // Energy gate at far end of X axis.
  const gatePts = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    gatePts.push([Math.cos(a) * 32, Math.sin(a) * 32, 0]);
  }
  for (let i = 0; i < 6; i++) {
    const a = gatePts[i], b = gatePts[(i + 1) % 6];
    addBeam([78 + a[0], a[1], a[2]], [78 + b[0], b[1], b[2]], 4.2, [0.15, 0.2, 0.26], 0.88, 0.34);
  }

  // Energy core device.
  add(sphereGeometry(4.2, 32, 48), [0, 0, 0], [1, 1, 1], [0, 0, 0], [0.55, 0.95, 1.0], 0.1, 0.15, 2.4);
  for (let i = 0; i < 3; i++) {
    add(cylinder, [0, 0, 0], [4.7 + i * 2.2, 4.7 + i * 2.2, 0.35], [Math.PI / 2, i * 0.55, 0], [0.3, 0.38, 0.46], 0.8, 0.4, 0.3);
  }

  // Satellites.
  function addSatellite(pos, orbitT, orbitR, orbitSpeed, scale = 1) {
    const body = boxGeometry(3.4, 2.4, 2.4);
    const panel = boxGeometry(9, 0.35, 3.4);
    world.push({
      kind: "satellite",
      base: pos,
      orbitT,
      orbitR,
      orbitSpeed,
      parts: [
        { mesh: body, pos: [0, 0, 0], scale: [scale, scale, scale], rot: [0, 0, 0], color: [0.2, 0.25, 0.3], metal: 0.85, rough: 0.38, emissive: 0 },
        { mesh: panel, pos: [-5.6 * scale, 0, 0], scale: [scale, scale, scale], rot: [0, 0, 0], color: [0.04, 0.11, 0.2], metal: 0.55, rough: 0.5, emissive: 0.03 },
        { mesh: panel, pos: [5.6 * scale, 0, 0], scale: [scale, scale, scale], rot: [0, 0, 0], color: [0.04, 0.11, 0.2], metal: 0.55, rough: 0.5, emissive: 0.03 },
        { mesh: boxGeometry(0.3, 4, 0.3), pos: [0, 2.3 * scale, 0], scale: [1, scale, 1], rot: [0, 0, 0], color: [0.2, 0.26, 0.32], metal: 0.9, rough: 0.3, emissive: 0 },
      ],
    });
  }
  addSatellite([40, 60, 26], 0.35, 32, 0.2, 1.5);
  addSatellite([-46, -58, 34], 0.72, 26, 0.16, 1.1);
  addSatellite([30, -44, -38], 0.16, 40, 0.12, 0.9);

  // ---------------------------------------------------------------- paths
  const ENTER_PATH = [
    [-108, 0, 0.5], [-103, 0, 0.7], [-98, 0, 1.5], [-79, -5, 4],
    [-54, -30, 12], [-20, -58, 20], [22, -55, 18], [52, -18, 6],
    [70, -2, 0], [93, 0, 0],
  ];
  const ENTER_LOOK = [
    [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, -8, 0],
    [0, 0, 0], [0, 0, 0], [0, 0, 0], [82, 0, 0],
    [96, 0, 0], [110, 0, 0],
  ];
  const EXIT_PATH = [
    [108, 0, 0], [103, 0, 0], [78, 0, 0], [68, 15, 8],
    [30, 62, 20], [-20, 70, 18], [-60, 20, 5], [-88, 0, 0], [-108, 0, 0],
  ];
  const EXIT_LOOK = [
    [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0],
    [0, 0, 0], [0, 0, 0], [-72, 0, 0], [-100, 0, 0], [-120, 0, 0],
  ];

  function cameraAt(path, look, t) {
    const dur = path.length - 3;
    const u = clamp(t * (path.length - 1) / dur, 0, 1);
    const pos = catmullRom(path, u);
    const target = catmullRom(look, u);
    return { pos, target };
  }

  // ------------------------------------------------------------ renderer
  const ext = gl.getExtension("EXT_color_buffer_float");
  let sceneFbo, sceneTex, sceneDepth;
  let brightFbo, brightTex;
  let blurFboA, blurTexA, blurFboB, blurTexB;

  function setupTargets(w, h) {
    function colorTarget(w, h) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, ext ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    }
    if (sceneFbo) {
      [sceneFbo, sceneTex, sceneDepth, brightFbo, brightTex, blurFboA, blurTexA, blurFboB, blurTexB].forEach((x) => gl.deleteTexture?.(x) || gl.deleteFramebuffer?.(x));
    }
    sceneTex = colorTarget(w, h);
    sceneDepth = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, sceneDepth);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    sceneFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, sceneDepth, 0);

    brightTex = colorTarget(w, h);
    brightFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, brightFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, brightTex, 0);

    blurTexA = colorTarget(w, h);
    blurFboA = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, blurFboA);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, blurTexA, 0);
    blurTexB = colorTarget(w, h);
    blurFboB = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, blurFboB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, blurTexB, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(canvas.clientWidth * dpr);
    canvas.height = Math.floor(canvas.clientHeight * dpr);
    setupTargets(canvas.width, canvas.height);
  }
  resize();
  window.addEventListener("resize", resize);

  function bindScene(program, view, proj) {
    gl.useProgram(program);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "uProj"), false, proj);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "uView"), false, view);
  }

  function renderWorld(view, proj, camPos, t) {
    const viewLoc = (p) => gl.getUniformLocation(p, "uView");
    const projLoc = (p) => gl.getUniformLocation(p, "uProj");
    gl.useProgram(sceneProgram);
    gl.uniformMatrix4fv(projLoc(sceneProgram), false, proj);
    gl.uniformMatrix4fv(viewLoc(sceneProgram), false, view);
    gl.uniform3fv(gl.getUniformLocation(sceneProgram, "uCamPos"), camPos);
    gl.uniform3fv(gl.getUniformLocation(sceneProgram, "uLightDir"), norm3([-0.55, -0.2, -0.6]));
    gl.uniform3fv(gl.getUniformLocation(sceneProgram, "uLightColor"), [1.15, 1.05, 0.9]);
    gl.uniform3fv(gl.getUniformLocation(sceneProgram, "uCorePos"), [0, 0, 0]);
    gl.uniform3fv(gl.getUniformLocation(sceneProgram, "uCoreColor"), [0.45, 0.9, 1.0]);
    gl.uniform1f(gl.getUniformLocation(sceneProgram, "uCoreStrength"), 1.0 + Math.sin(t * 1.7) * 0.2);

    for (const obj of world) {
      if (obj.kind === "satellite") {
        const a = obj.orbitT + t * obj.orbitSpeed;
        const pos = [obj.base[0] + Math.cos(a) * obj.orbitR, obj.base[1], obj.base[2] + Math.sin(a) * obj.orbitR];
        for (const part of obj.parts) {
          drawMesh(part.mesh, add3(pos, part.pos), part.scale, part.rot, part.color, part.metal, part.rough, part.emissive);
        }
      } else {
        drawMesh(obj.mesh, obj.pos, obj.scale, obj.rot, obj.color, obj.metal, obj.rough, obj.emissive);
      }
    }

    gl.useProgram(planetProgram);
    gl.uniformMatrix4fv(projLoc(planetProgram), false, proj);
    gl.uniformMatrix4fv(viewLoc(planetProgram), false, view);
    gl.uniform3fv(gl.getUniformLocation(planetProgram, "uCamPos"), camPos);
    gl.uniform3fv(gl.getUniformLocation(planetProgram, "uLightDir"), norm3([-0.55, -0.2, -0.6]));
    gl.uniform3fv(gl.getUniformLocation(planetProgram, "uLightColor"), [1.15, 1.05, 0.9]);
    gl.uniform1f(gl.getUniformLocation(planetProgram, "uTime"), t);
    gl.uniform3fv(gl.getUniformLocation(planetProgram, "uPlanetCenter"), [110, 125, -35]);
    gl.uniform1f(gl.getUniformLocation(planetProgram, "uRadius"), 55);
    const pModel = mat4Translation(110, 125, -35);
    const pNormal = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniformMatrix4fv(gl.getUniformLocation(planetProgram, "uModel"), false, pModel);
    gl.uniformMatrix3fv(gl.getUniformLocation(planetProgram, "uNormalMat"), false, pNormal);
    gl.bindVertexArray(planet.vao);
    gl.drawElements(gl.TRIANGLES, planet.count, gl.UNSIGNED_INT, 0);
  }

  function drawMesh(mesh, pos, scale, rot, color, metal, rough, emissive) {
    let model = mat4Translation(pos[0], pos[1], pos[2]);
    model = mat4Multiply(model, mat4RotationZ(rot[2]));
    model = mat4Multiply(model, mat4RotationY(rot[1]));
    model = mat4Multiply(model, mat4RotationX(rot[0]));
    model = mat4Multiply(model, mat4Scale(scale[0], scale[1], scale[2]));
    const normalMat = new Float32Array([
      model[0], model[1], model[2],
      model[4], model[5], model[6],
      model[8], model[9], model[10],
    ]);
    gl.uniformMatrix4fv(gl.getUniformLocation(sceneProgram, "uModel"), false, model);
    gl.uniformMatrix3fv(gl.getUniformLocation(sceneProgram, "uNormalMat"), false, normalMat);
    gl.uniform3fv(gl.getUniformLocation(sceneProgram, "uBaseColor"), color);
    gl.uniform1f(gl.getUniformLocation(sceneProgram, "uMetal"), metal);
    gl.uniform1f(gl.getUniformLocation(sceneProgram, "uRough"), rough);
    gl.uniform1f(gl.getUniformLocation(sceneProgram, "uEmissive"), emissive);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }

  function drawSky(view, proj, camPos) {
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(skyProgram);
    gl.uniform3fv(gl.getUniformLocation(skyProgram, "uForward"), norm3(sub3([0, 0, 0], camPos)));
    gl.uniform3fv(gl.getUniformLocation(skyProgram, "uRight"), norm3([view[0], view[4], view[8]]));
    gl.uniform3fv(gl.getUniformLocation(skyProgram, "uUp"), norm3([view[1], view[5], view[9]]));
    gl.uniform1f(gl.getUniformLocation(skyProgram, "uTanFov"), 1 / proj[5]);
    gl.uniform1f(gl.getUniformLocation(skyProgram, "uAspect"), canvas.width / canvas.height);
    gl.uniform1f(gl.getUniformLocation(skyProgram, "uTime"), window.__ncTime || 0);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function fullscreen(program, texture, w, h) {
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(program, "uTex"), 0);
    gl.bindVertexArray(quadVao);
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function renderFrame(t, mode) {
    window.__ncTime = t;
    const dur = mode === "enter" ? 16 : 14;
    const path = mode === "enter" ? ENTER_PATH : EXIT_PATH;
    const look = mode === "enter" ? ENTER_LOOK : EXIT_LOOK;
    const cam = cameraAt(path, look, clamp(t / dur, 0, 1));
    const fov = (mode === "enter" ? 42 + Math.sin(t * 0.2) * 2 : 44) * Math.PI / 180;
    const aspect = canvas.width / canvas.height;
    const proj = mat4Perspective(fov, aspect, 0.1, 600);
    const view = mat4LookAt(cam.pos, cam.target, [0, 1, 0]);

    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.01, 0.02, 0.04, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawSky(view, proj, cam.pos);
    gl.enable(gl.DEPTH_TEST);
    renderWorld(view, proj, cam.pos, t);

    // Bloom passes.
    gl.bindFramebuffer(gl.FRAMEBUFFER, brightFbo);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(brightProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.uniform1i(gl.getUniformLocation(brightProgram, "uTex"), 0);
    gl.uniform1f(gl.getUniformLocation(brightProgram, "uThreshold"), 0.65);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, blurFboA);
    gl.useProgram(blurProgram);
    gl.uniform1i(gl.getUniformLocation(blurProgram, "uTex"), 0);
    gl.uniform2f(gl.getUniformLocation(blurProgram, "uDir"), 1.15 / canvas.width, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, brightTex);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, blurFboB);
    gl.useProgram(blurProgram);
    gl.uniform1i(gl.getUniformLocation(blurProgram, "uTex"), 0);
    gl.uniform2f(gl.getUniformLocation(blurProgram, "uDir"), 0, 1.15 / canvas.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, blurTexA);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(compositeProgram);
    gl.uniform1i(gl.getUniformLocation(compositeProgram, "uScene"), 0);
    gl.uniform1i(gl.getUniformLocation(compositeProgram, "uBloom"), 1);
    gl.uniform1f(gl.getUniformLocation(compositeProgram, "uBloomStrength"), 0.55);
    gl.uniform1f(gl.getUniformLocation(compositeProgram, "uExposure"), 1.12);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, blurTexB);
    gl.bindVertexArray(quadVao);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  window.NANOCORE = {
    renderFrameAt(t, mode = "enter") {
      renderFrame(t, mode);
      const readout = document.getElementById("readout");
      readout.textContent = `${mode.toUpperCase()}  t=${t.toFixed(2)}s`;
    },
  };
})();
