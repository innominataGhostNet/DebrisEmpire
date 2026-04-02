import type { Axial } from '$lib/hex/coords.js';
import { worldToAxial } from '$lib/hex/coords.js';

export type Camera2D = {
	/** World point shown at screen center. */
	panX: number;
	panY: number;
	zoom: number;
	/** CSS pixels per world unit at zoom 1 (larger = more zoomed in). */
	pixelsPerWorld: number;
	cssWidth: number;
	cssHeight: number;
};

function pixelsPerWorldEffective(cam: Camera2D): number {
	return cam.zoom * cam.pixelsPerWorld;
}

/**
 * Column-major mat3: transforms vec3(wx, wy, 1) to vec3(ndc_x, ndc_y, 1)
 * with ndc x,y in [-1,1], y up in NDC matching world y up.
 */
export function worldToNdcMatrix(cam: Camera2D): Float32Array {
	const w = cam.cssWidth;
	const h = cam.cssHeight;
	const P = pixelsPerWorldEffective(cam);
	return new Float32Array([
		(2 * P) / w,
		0,
		0,
		0,
		(2 * P) / h,
		0,
		(-2 * P * cam.panX) / w,
		(-2 * P * cam.panY) / h,
		1
	]);
}

/**
 * Normalized coords in element: u,v in [0,1], origin top-left (u right, v down).
 * Returns world (x,y), world y increases upward.
 */
export function uvToWorld(u: number, v: number, cam: Camera2D): { x: number; y: number } {
	const ndcX = u * 2 - 1;
	const ndcY = 1 - v * 2;
	const P = pixelsPerWorldEffective(cam);
	const w = cam.cssWidth;
	const h = cam.cssHeight;
	return {
		x: (ndcX * w) / (2 * P) + cam.panX,
		y: (ndcY * h) / (2 * P) + cam.panY
	};
}

export function pickAxialFromEvent(
	ev: PointerEvent,
	canvas: HTMLCanvasElement,
	cam: Camera2D,
	hexSize: number
): Axial | null {
	const rect = canvas.getBoundingClientRect();
	const u = (ev.clientX - rect.left) / rect.width;
	const v = (ev.clientY - rect.top) / rect.height;
	if (u < 0 || u > 1 || v < 0 || v > 1) return null;
	const { x, y } = uvToWorld(u, v, cam);
	return worldToAxial(x, y, hexSize);
}
