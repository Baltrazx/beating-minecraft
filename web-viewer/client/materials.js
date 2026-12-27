// The shader for block geometry: array texture, baked shading, sky and block light, fog.
//
// Four passes, one draw call per column each: solid (no discard, so the graphics card can skip
// hidden pixels early), cutout (leaves, plants), blend (water, glass) and skin (block entities).
// With `cut` the pixels between the camera and the bot are left out, so it can be seen in caves.
const THREE = require('three')

const vertex = `
precision highp float;
precision highp int;
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float daylight;
uniform float ambient;
uniform float time;
in vec4 position;
in vec2 uv;
in vec4 color;
in vec4 light;
out vec3 vUv;
out vec3 vColor;
out float vDistance;
#ifdef CUT
out vec3 vWorld;
#endif
void main () {
  vec4 view = modelViewMatrix * vec4(position.xyz, 1.0);
  gl_Position = projectionMatrix * view;
  float level = max(light.x / 255.0 * daylight, light.y / 255.0);
  vColor = color.rgb * mix(ambient, 1.0, level / (4.0 - 3.0 * level));
  float frame = light.z > 0.0 ? mod(floor(time * 8.0), light.z) : 0.0;
  vUv = vec3(uv / 256.0, position.w + frame);
  vDistance = length(view.xyz);
#ifdef CUT
  vWorld = (modelMatrix * vec4(position.xyz, 1.0)).xyz;
#endif
}`

const fragment = `
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray atlas[PAGES];
// a texture holds 2048 layers, the next ones are in the next texture
vec4 pick (vec3 at) {
#if PAGES == 1
  return texture(atlas[0], at);
#else
  vec2 dx = dFdx(at.xy);
  vec2 dy = dFdy(at.xy);
  float layer = floor(at.z + 0.5);
  if (layer < 2048.0) return textureGrad(atlas[0], vec3(at.xy, layer), dx, dy);
#if PAGES > 2
  if (layer >= 4096.0) return textureGrad(atlas[2], vec3(at.xy, layer - 4096.0), dx, dy);
#endif
  return textureGrad(atlas[1], vec3(at.xy, layer - 2048.0), dx, dy);
#endif
}
uniform vec3 fogColor;
uniform float fogNear;
uniform float fogFar;
#ifdef SKIN
uniform float portal;
uniform float time;
// the End portal and gateway: layers of stars over each other on the screen, each drifting its own way
vec3 stars () {
  vec3 sum = vec3(0.03, 0.1, 0.13);
  vec3 tints[6] = vec3[](vec3(0.25, 0.72, 0.63), vec3(0.16, 0.5, 0.69), vec3(0.48, 0.31, 0.75), vec3(0.78, 0.94, 0.88), vec3(0.18, 0.62, 0.47), vec3(0.3, 0.4, 0.8));
  for (int i = 0; i < 6; i++) {
    float n = float(i);
    float turn = n * 2.4;
    vec2 at = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * gl_FragCoord.xy / (420.0 - n * 45.0);
    at += vec2(n * 0.37, n * 0.71 + time * (0.012 + n * 0.006));
    sum += texture(atlas[0], vec3(fract(at), portal)).rgb * tints[i] * 1.3;
  }
  return sum;
}
#endif
in vec3 vUv;
in vec3 vColor;
in float vDistance;
out vec4 result;
#ifdef CUT
uniform vec3 cutFrom;
uniform vec3 cutTo;
in vec3 vWorld;
// leave a round window in whatever stands between the camera and the bot
void window_ () {
  vec3 line = cutTo - cutFrom;
  float t = dot(vWorld - cutFrom, line) / dot(line, line);
  float reach = 1.0 - 0.8 / max(1.0, length(line));
  if (t >= reach) return;
  // the floor the bot stands on stays
  if (vWorld.y < cutTo.y - 1.5) return;
  float radius = 0.75 + 0.65 * clamp(t, 0.0, 1.0);
  if (distance(vWorld, cutFrom + line * clamp(t, 0.0, 1.0)) < radius) discard;
}
#endif
void main () {
#ifdef CUT
  window_();
#endif
  vec4 texel = pick(vUv);
#if defined(CUTOUT)
  if (texel.a < 0.4) discard;
  texel.a = 1.0;
#elif defined(BLEND)
  if (texel.a < 0.02) discard;
#else
  texel.a = 1.0;
#endif
  vec3 shade = vColor;
#ifdef SKIN
  if (abs(vUv.z - portal) < 0.5) {
    texel = vec4(stars(), 1.0);
    shade = vec3(1.0);
  }
#endif
  result = vec4(mix(texel.rgb * shade, fogColor, smoothstep(fogNear, fogFar, vDistance)), texel.a);
}`

const PASSES = ['solid', 'cutout', 'blend', 'skin']

// { atlas, skins }: lists of textures, one set of assets.js; returns { plain: { solid, ... }, cut: { solid, ... } }
function blockMaterials ({ atlas, skins, portal = -1 }, uniforms) {
  const make = (pass, cut) => {
    const pages = (pass === 'skin' ? skins : atlas).slice(0, 3)
    const defines = { PAGES: pages.length }
    if (pass === 'cutout' || pass === 'skin') defines.CUTOUT = 1
    if (pass === 'blend') defines.BLEND = 1
    if (cut) defines.CUT = 1
    if (pass === 'skin') defines.SKIN = 1
    return new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: vertex,
      fragmentShader: fragment,
      defines,
      uniforms: { atlas: { value: pages }, portal: { value: portal }, ...uniforms },
      transparent: pass === 'blend',
      side: pass === 'blend' || pass === 'skin' ? THREE.DoubleSide : THREE.FrontSide
    })
  }
  return Object.fromEntries(['plain', 'cut'].map((name) => [name, Object.fromEntries(PASSES.map((pass) => [pass, make(pass, name === 'cut')]))]))
}

function blockGeometry (surface) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(surface.pos, 4))
  geometry.setAttribute('uv', new THREE.BufferAttribute(surface.uv, 2))
  geometry.setAttribute('color', new THREE.BufferAttribute(surface.color, 4, true))
  geometry.setAttribute('light', new THREE.BufferAttribute(surface.light, 4))
  geometry.setIndex(new THREE.BufferAttribute(surface.index, 1))
  // only used to order transparent meshes: not worth computing from every vertex
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(512, 512, 512), 1e5)
  return geometry
}

module.exports = { PASSES, blockMaterials, blockGeometry }
