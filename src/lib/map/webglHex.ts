/** Static flat-top hex mesh in unit space (center-to-vertex radius = 1). */

export function createUnitHexMesh(): { positions: Float32Array; indices: Uint16Array } {
	const positions = new Float32Array(2 * 7);
	positions[0] = 0;
	positions[1] = 0;
	for (let i = 0; i < 6; i++) {
		const a = (Math.PI / 3) * i - Math.PI / 6;
		positions[2 + i * 2] = Math.cos(a);
		positions[2 + i * 2 + 1] = Math.sin(a);
	}
	const indices = new Uint16Array(18);
	let o = 0;
	for (let i = 0; i < 6; i++) {
		const a = 1 + i;
		const b = 1 + ((i + 1) % 6);
		indices[o++] = 0;
		indices[o++] = a;
		indices[o++] = b;
	}
	return { positions, indices };
}

export function compileProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
	const vs = gl.createShader(gl.VERTEX_SHADER)!;
	gl.shaderSource(vs, vsSrc);
	glCOMPILE(gl, vs);

	const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
	gl.shaderSource(fs, fsSrc);
	glCOMPILE(gl, fs);

	const prog = gl.createProgram()!;
	gl.attachShader(prog, vs);
	gl.attachShader(prog, fs);
	gl.linkProgram(prog);
	if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
		const err = gl.getProgramInfoLog(prog);
		gl.deleteProgram(prog);
		throw new Error(`Program link: ${err}`);
	}
	gl.deleteShader(vs);
	gl.deleteShader(fs);
	return prog;
}

function glCOMPILE(gl: WebGL2RenderingContext, shader: WebGLShader): void {
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const err = gl.getShaderInfoLog(shader);
		gl.deleteShader(shader);
		throw new Error(`Shader compile: ${err}`);
	}
}

export const VERT_SRC = `#version 300 es
uniform mat3 u_worldToNdc;
uniform float u_hexSize;
in vec2 a_local;
in vec2 a_center;
in float a_terrain;
in float a_fog;
in float a_instanceId;
in float a_building;
in float a_exploreProg;
in float a_pendingExplore;
in float a_riverKind;
in float a_riverRot;
in float a_debugRing;
in float a_lakeDecalKind;
in float a_lakeDecalRot;
out vec2 v_world;
out vec2 v_localHex;
out float v_terrain;
out float v_fog;
flat out int v_instanceId;
flat out float v_building;
flat out float v_exploreProg;
flat out float v_pendingExplore;
flat out float v_riverKind;
flat out float v_riverRot;
flat out float v_debugRing;
flat out float v_lakeDecalKind;
flat out float v_lakeDecalRot;

void main() {
  vec2 world = a_center + a_local * u_hexSize;
  vec3 ndc = u_worldToNdc * vec3(world, 1.0);
  gl_Position = vec4(ndc.xy, 0.0, 1.0);
  v_world = world;
  v_localHex = a_local;
  v_terrain = a_terrain;
  v_fog = a_fog;
  v_instanceId = int(a_instanceId);
  v_building = a_building;
  v_exploreProg = a_exploreProg;
  v_pendingExplore = a_pendingExplore;
  v_riverKind = a_riverKind;
  v_riverRot = a_riverRot;
  v_debugRing = a_debugRing;
  v_lakeDecalKind = a_lakeDecalKind;
  v_lakeDecalRot = a_lakeDecalRot;
}
`;

export const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_world;
in vec2 v_localHex;
in float v_terrain;
in float v_fog;
flat in int v_instanceId;
flat in float v_building;
flat in float v_exploreProg;
flat in float v_pendingExplore;
flat in float v_riverKind;
flat in float v_riverRot;
flat in float v_debugRing;
flat in float v_lakeDecalKind;
flat in float v_lakeDecalRot;
uniform int u_pickId;
uniform int u_showDebugRings;
uniform int u_hasTexture;
uniform float u_texScale;
uniform sampler2D u_tex;
uniform int u_hasCityTex;
uniform sampler2D u_city;
uniform int u_hasExtractorTex;
uniform sampler2D u_extractor;
uniform int u_hasRiverAdjTex;
uniform sampler2D u_riverAdj;
uniform int u_hasRiverOppTex;
uniform sampler2D u_riverOpp;
uniform int u_hasRiverOtherTex;
uniform sampler2D u_riverOther;
uniform int u_hasOceanTex;
uniform sampler2D u_ocean;
uniform int u_hasHillOverlayTex;
uniform sampler2D u_hillOverlay;
uniform int u_hasStoneTex;
uniform sampler2D u_stone;
uniform int u_hasMountainOverlayTex;
uniform sampler2D u_mountainOverlay;
uniform int u_hasLake0Tex;
uniform sampler2D u_lake0;
uniform int u_hasLake1Tex;
uniform sampler2D u_lake1;
out vec4 outColor;

/* Subtle per-type multipliers — all stay readable as meadow-like grass. */
vec3 terrainMeadowTint(float id) {
  int i = int(id + 0.5);
  if (i == 1) return vec3(0.72, 0.74, 0.77);
  if (i == 2) return vec3(0.90, 0.98, 1.05);
  if (i == 3) return vec3(0.86, 0.94, 0.85);
  if (i == 4) return vec3(0.98, 0.93, 1.03);
  if (i == 5) return vec3(1.05, 0.95, 0.90);
  if (i == 6) return vec3(1.06, 1.01, 0.91);
  if (i == 7) return vec3(1.01, 1.02, 1.05);
  if (i == 8) return vec3(0.82, 0.96, 1.08);
  if (i == 9) return vec3(0.84, 1.01, 1.06);
  if (i == 10) return vec3(0.88, 1.00, 1.12);
  if (i == 11) return vec3(0.62, 0.78, 0.96);
  if (i == 12) return vec3(0.86, 0.86, 0.88);
  return vec3(1.0);
}

vec3 terrainColor(float id) {
  vec3 meadow = vec3(0.32, 0.58, 0.28);
  return clamp(meadow * terrainMeadowTint(id), 0.0, 1.0);
}

/* Signed distance to a regular flat-top hex with circumradius r. */
float sdHex(vec2 p, float r) {
  vec2 q = abs(p);
  return max(dot(q, normalize(vec2(1.0, 1.7320508075688772))), q.x) - r;
}

vec2 rotateUv(vec2 uv, float angle) {
  float s = sin(angle);
  float c = cos(angle);
  vec2 p = uv - vec2(0.5);
  return vec2(c * p.x - s * p.y, s * p.x + c * p.y) + vec2(0.5);
}

void main() {
  vec3 c;
  int terrainId = int(v_terrain + 0.5);
  vec2 uv = fract(v_world * u_texScale);
  if (terrainId == 8 && u_hasOceanTex != 0) {
    c = texture(u_ocean, uv).rgb;
  } else if (terrainId == 11 && u_hasOceanTex != 0) {
    vec3 deepBase = texture(u_ocean, uv).rgb;
    c = deepBase * vec3(0.66, 0.74, 0.82);
  } else if (terrainId == 10 && v_lakeDecalKind > 0.5) {
    /* lakeDecalKind: 1/2 = isolated (lake-0), 3/4 = one lake neighbor (lake-1, rotated). */
    int lk = int(v_lakeDecalKind + 0.5);
    bool useStone = (lk == 2 || lk == 4);
    if (!useStone) {
      if (u_hasTexture != 0) {
        c = clamp(texture(u_tex, uv).rgb * terrainMeadowTint(v_terrain), 0.0, 1.0);
      } else {
        c = terrainColor(v_terrain);
      }
    } else {
      if (u_hasStoneTex != 0) {
        c = clamp(texture(u_stone, uv).rgb * vec3(0.80, 0.82, 0.85), 0.0, 1.0);
      } else if (u_hasTexture != 0) {
        c = clamp(texture(u_tex, uv).rgb * terrainMeadowTint(v_terrain), 0.0, 1.0);
      } else {
        c = terrainColor(v_terrain);
      }
    }
    vec2 luv = v_localHex * 0.5 + vec2(0.5);
    luv = clamp(luv, vec2(0.001), vec2(0.999));
    if (lk == 1 || lk == 2) {
      if (u_hasLake0Tex != 0) {
        vec4 lcol = texture(u_lake0, luv);
        if (lcol.a > 0.03) {
          c = mix(c, lcol.rgb, lcol.a * 0.94);
        }
      }
    } else if ((lk == 3 || lk == 4) && u_hasLake1Tex != 0) {
      float rot = v_lakeDecalRot * 1.0471975511965976;
      luv = rotateUv(luv, rot);
      vec4 lcol = texture(u_lake1, luv);
      if (lcol.a > 0.03) {
        c = mix(c, lcol.rgb, lcol.a * 0.94);
      }
    }
  } else if (terrainId == 10 && u_hasOceanTex != 0) {
    // Lakes use the same ocean texture, but brighter/lighter than open sea.
    vec3 lakeBase = texture(u_ocean, uv).rgb;
    c = mix(lakeBase, vec3(0.86, 0.94, 1.0), 0.22);
  } else if (terrainId == 1 && u_hasStoneTex != 0) {
    // ROCK: dedicated stone albedo + optional per-hex mountain decal.
    c = clamp(texture(u_stone, uv).rgb * vec3(0.80, 0.82, 0.85), 0.0, 1.0);
    if (u_hasMountainOverlayTex != 0) {
      vec2 muv = v_localHex * 0.5 + vec2(0.5);
      muv = clamp(muv, vec2(0.001), vec2(0.999));
      vec4 mcol = texture(u_mountainOverlay, muv);
      if (mcol.a > 0.03) {
        c = mix(c, mcol.rgb, mcol.a * 0.94);
      }
    }
  } else if (terrainId == 1 && u_hasTexture != 0) {
    // ROCK fallback: grass texture, desaturated (no stone asset).
    vec3 tx = texture(u_tex, uv).rgb;
    float g = dot(tx, vec3(0.299, 0.587, 0.114));
    c = vec3(g) * vec3(0.80, 0.82, 0.85);
  } else if (terrainId == 12 && u_hasTexture != 0) {
    // HILLS: same grass base as meadows, plus optional per-hex decal.
    c = clamp(texture(u_tex, uv).rgb * terrainMeadowTint(v_terrain), 0.0, 1.0);
    if (u_hasHillOverlayTex != 0) {
      vec2 huv = v_localHex * 0.5 + vec2(0.5);
      huv = clamp(huv, vec2(0.001), vec2(0.999));
      vec4 hcol = texture(u_hillOverlay, huv);
      if (hcol.a > 0.03) {
        c = mix(c, hcol.rgb, hcol.a * 0.94);
      }
    }
  } else if (u_hasTexture != 0) {
    c = clamp(texture(u_tex, uv).rgb * terrainMeadowTint(v_terrain), 0.0, 1.0);
  } else {
    c = terrainColor(v_terrain);
  }
  float f = v_fog;
  if (f < 0.5) {
    c *= 0.12;
  } else if (f < 1.5) {
    float g = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(c, vec3(g), 0.55);
    c *= 0.72;
  }
  if (v_exploreProg > 0.0) {
    float prog = clamp(v_exploreProg, 0.0, 1.0);
    float dOuter = sdHex(v_localHex, 0.78);
    float dInner = sdHex(v_localHex, 0.66);
    float outerMask = 1.0 - smoothstep(-0.018, 0.018, dOuter);
    float innerMask = 1.0 - smoothstep(-0.018, 0.018, dInner);
    float borderSoft = clamp(outerMask - innerMask, 0.0, 1.0);
    if (borderSoft > 0.001) {
      float theta = atan(v_localHex.y, v_localHex.x);
      float u = fract(0.25 - theta * 0.15915494309189533577);
      float unfilled = prog >= 0.999 ? 0.0 : smoothstep(prog - 0.015, prog + 0.015, u);
      vec3 track = vec3(0.08, 0.09, 0.11);
      vec3 fillCol = vec3(0.2, 0.78, 0.52);
      vec3 ringRgb = mix(fillCol, track, unfilled);
      c = mix(c, ringRgb, borderSoft * 0.9);
    }
  }
  if (u_pickId >= 0 && v_instanceId == u_pickId) {
    c = mix(c, vec3(1.0, 0.92, 0.35), 0.45);
  }
  if (v_pendingExplore > 0.5) {
    vec3 pend = vec3(0.98, 0.86, 0.18);
    c = mix(c, pend, 0.40);
  }
  if (u_showDebugRings != 0 && v_debugRing > 0.5) {
    // High-visibility inset debug border for even rings.
    float dOuter = sdHex(v_localHex, 0.92);
    float dInner = sdHex(v_localHex, 0.80);
    float outerMask = 1.0 - smoothstep(-0.02, 0.02, dOuter);
    float innerMask = 1.0 - smoothstep(-0.02, 0.02, dInner);
    float borderMask = clamp(outerMask - innerMask, 0.0, 1.0);
    if (borderMask > 0.001) {
      vec3 ringLine = vec3(1.0, 0.15, 0.7);
      c = mix(c, ringLine, borderMask * 0.95);
    }
  }
  if (v_riverKind > 0.5) {
    vec2 ruv = v_localHex * 0.5 + vec2(0.5);
    ruv = clamp(ruv, vec2(0.001), vec2(0.999));
    // Positive angle = CCW in UV space; matches axial neighbor index stepping in tileGen.
    ruv = rotateUv(ruv, v_riverRot * 1.0471975511965976);
    vec4 rcol = vec4(0.0);
    if (v_riverKind < 1.5 && u_hasRiverAdjTex != 0) {
      rcol = texture(u_riverAdj, ruv);
    } else if (v_riverKind < 2.5 && u_hasRiverOppTex != 0) {
      rcol = texture(u_riverOpp, ruv);
    } else if (u_hasRiverOtherTex != 0) {
      rcol = texture(u_riverOther, ruv);
    }
    if (rcol.a > 0.03) {
      c = mix(c, rcol.rgb, rcol.a * 0.96);
    }
  }
  if (v_building > 0.5) {
    vec2 buv = v_localHex * 0.5 + vec2(0.5);
    buv = clamp(buv, vec2(0.001), vec2(0.999));
    vec4 bcol = vec4(0.0);
    if (v_building < 1.5 && u_hasCityTex != 0) {
      bcol = texture(u_city, buv);
    } else if (v_building > 1.5 && u_hasExtractorTex != 0) {
      bcol = texture(u_extractor, buv);
    }
    if (bcol.a > 0.04) {
      c = mix(c, bcol.rgb, bcol.a * 0.92);
    }
  }
  outColor = vec4(c, 1.0);
}
`;
