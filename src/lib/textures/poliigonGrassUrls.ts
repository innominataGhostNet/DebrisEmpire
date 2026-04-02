/**
 * Poliigon “Grass Patchy Ground 4585” — BaseColor bundled for the hex POC.
 * Siblings under `src/textures/2K/` (AO, metallic, normal, roughness, `.mtlx`, TIFF displacement)
 * can be added with `?url` imports when you implement PBR; each import is included in the client bundle.
 */
import baseColorUrl from '../../textures/2K/Poliigon_GrassPatchyGround_4585_BaseColor.jpg?url';

export const poliigonGrass4585 = {
	baseColor: baseColorUrl
} as const;
