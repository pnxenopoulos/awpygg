// WebGL 2 fallback for browsers and devices without a WebGPU adapter.
const sceneBlock = `
layout(std140) uniform Scene {
  mat4 view, light;
  vec4 sun, bounds, camera;
};
`;

const vertex = `#version 300 es
${sceneBlock}
layout(location=0) in vec4 point;
out vec3 p;
flat out float kind;
uniform bool fromSun;
void main() {
  p = point.xyz;
  kind = point.w;
  gl_Position = (fromSun ? light : view) * vec4(p, 1.);
  gl_Position.z = gl_Position.z * 2. - gl_Position.w;
}
`;

const fragment = `#version 300 es
precision highp float;
${sceneBlock}
uniform highp sampler2DShadow shadow;
in vec3 p;
flat in float kind;
out vec4 color;
void main() {
  vec3 n = normalize(cross(dFdx(p), dFdy(p)));
  float diffuse = max(0., dot(n, sun.xyz));
  if (kind == 1. && p.z > sun.w) discard;
  vec3 l = (light * vec4(p, 1.)).xyz;
  float depth = l.z - .00008 - .00016 / max(.12, diffuse);
  float lit = texture(shadow, vec3(l.xy * .5 + .5, depth));
  if (kind != 1.) {
    vec3 team = kind >= 3. ? vec3(.2, .63, 1.) : vec3(1., .57, .13);
    float tint = (.68 + .46 * diffuse * lit + .17 * n.z) * (1. - fract(kind));
    color = vec4(team * tint, 1.);
    return;
  }
  vec3 q = (p - bounds.xyz) / bounds.w;
  vec3 sky = vec3(.31, .375, .46) + vec3(.15, .15, .14) * n.z + .055 * n.x - .035 * n.y;
  vec3 sunlight = vec3(.65, .46, .25) * lit * diffuse;
  vec3 stone = (sky + sunlight) * (.86 + .19 * smoothstep(-.07, .09, q.z));
  float haze = smoothstep(.41, .69, max(abs(q.x), abs(q.y)));
  float fog = .32 * smoothstep(450., 3600., distance(p, camera.xyz)) * camera.w;
  vec3 shaded = mix(stone, vec3(.74, .82, .89), fog);
  color = vec4(mix(shaded, vec3(.075, .095, .13), haze), 1.);
}
`;

export function webgl(canvas, lost) {
  const gl = canvas.getContext('webgl2', { antialias: true });
  if (!gl) throw Error('3D requires WebGPU or WebGL 2. Check browser hardware acceleration.');
  canvas.addEventListener('webglcontextlost', lost, { once: true });
  function program(source) {
    const result = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, source]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(result, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(result);
    if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(result));
    gl.uniformBlockBinding(result, gl.getUniformBlockIndex(result, 'Scene'), 0);
    return result;
  }
  const world = program(fragment);
  const sun = program(`#version 300 es
    precision highp float;
    ${sceneBlock}
    in vec3 p;
    void main() { if (p.z > sun.w) discard; }
  `);
  gl.useProgram(sun);
  gl.uniform1i(gl.getUniformLocation(sun, 'fromSun'), 1);
  const target = gl.createFramebuffer();
  const shadow = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, shadow);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 2048, 2048);
  for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error('Could not initialize the shadow buffer.');
  const vertices = gl.createBuffer(), indices = gl.createBuffer(), players = gl.createBuffer();
  const uniforms = gl.createBuffer();
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, uniforms);
  gl.enable(gl.DEPTH_TEST);
  gl.enableVertexAttribArray(0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  let count, previousCut;
  return {
    name: 'WebGL 2',
    upload(mesh) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      count = mesh.indices.length;
      previousCut = undefined;
    },
    draw(scene, actors) {
      gl.bufferData(gl.UNIFORM_BUFFER, scene, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      if (previousCut !== scene[35]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, 2048, 2048);
        gl.useProgram(sun);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
        previousCut = scene[35];
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(world);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
      if (actors.length) {
        gl.bindBuffer(gl.ARRAY_BUFFER, players);
        gl.bufferData(gl.ARRAY_BUFFER, actors, gl.STREAM_DRAW);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, actors.length / 4);
      }
    },
  };
}
