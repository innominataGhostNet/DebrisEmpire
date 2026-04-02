const imagePromiseCache = new Map<string, Promise<HTMLImageElement>>();

/** Load an HTMLImageElement once per URL; resolves when `decode()`/`onload` finishes. */
export function loadImage(src: string): Promise<HTMLImageElement> {
	const cached = imagePromiseCache.get(src);
	if (cached) return cached;

	const p = new Promise<HTMLImageElement>((resolve, reject) => {
		const img = new Image();
		img.onload = () => {
			void img.decode().then(
				() => resolve(img),
				() => resolve(img)
			);
		};
		img.onerror = () => {
			imagePromiseCache.delete(src);
			reject(new Error(`Failed to load image: ${src}`));
		};
		img.src = src;
	});

	imagePromiseCache.set(src, p);
	return p;
}

/**
 * Upload image to a new 2D texture (repeat + mipmaps).
 * Flip Y so image top matches world +Y when sampling with world XZ-style coords.
 */
export function createTexture2DFromImage(
	gl: WebGL2RenderingContext,
	image: TexImageSource
): WebGLTexture {
	const tex = gl.createTexture();
	if (!tex) throw new Error('createTexture failed');
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
	gl.generateMipmap(gl.TEXTURE_2D);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	gl.bindTexture(gl.TEXTURE_2D, null);
	return tex;
}

/** Clamp edges, no mips — for sprite / UI overlays with alpha. */
export function createSpriteTexture2D(
	gl: WebGL2RenderingContext,
	image: TexImageSource
): WebGLTexture {
	const tex = gl.createTexture();
	if (!tex) throw new Error('createTexture failed');
	gl.bindTexture(gl.TEXTURE_2D, tex);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	gl.bindTexture(gl.TEXTURE_2D, null);
	return tex;
}
