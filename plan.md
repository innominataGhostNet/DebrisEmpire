Xenotycoon – Orbital Colony
Overall Game Plan
(Web-based idle/incremental game built with SvelteKit – fully server-authoritative)
Core Concept
You command a massive colony ship in orbit around the alien planet Xerion. You drop buildings from orbit, harvest resources on the surface, convert them into Credits, and use those Credits to expand your empire. The goal is endless planetary exploitation on a huge but finite map that can be expanded in late game. No prestige, no units, pure tile-based idle + active clicking.
Economy Flow

Ground resources are produced by extractors on the planet (flat rates, distance-independent).
Excess ground resources shuttle to orbit and convert into Credits on a fixed server tick (see Technical Architecture).
Credits are used for:
Dropping all buildings from orbit (flat cost, no distance penalty)
Exploring unrevealed tiles via Exploration Points (EP)

Power is mandatory and server-authoritative:
- Starter Primary Hab produces **100 kW**.
- Each Extractor consumes **50 kW**.
- Power deficits disable powered buildings (no partial output while brownout).
- Power state is evaluated each server tick and after every build/upgrade action.

Roads are the only thing built locally using ground resources (Stone → Concrete → Asphalt → Alloy).

Map System

Hex grid, procedurally generated, centered on starting landing pod.
Finite base size: 100 rings from center (~31,000+ tiles total).
Late-game expansion: Unlockable via tech (adds +25 rings per expansion, repeatable, progressively more expensive).
Fog of War:
Black void for any tile not bordering an explored tile.
Preview frontier: tiles directly bordering explored tiles are generated on the server, stored as unexplored, and include what the client needs to render (e.g. biome / desaturated hint) plus that tile’s required EP total and any partial EP progress. Only explored tiles and current preview-tiles are sent to the client—unexplored tiles that are not in the preview ring are omitted (true void: no payload).
You can only click to explore tiles in the preview layer.

Exploration:
Pure tile clicking – no units or drones.
Per-tile progress funded by Credits: spending Credits adds exploration progress to that tile until it reaches the required total (partial progress is saved per tile). Baseline tuning e.g. 10 Credits per EP; Credits per EP stays the yardstick while exploration tech and supply-line upgrades grant more EP per click at that same rate, so fewer clicks finish a tile.
Every tile has a required EP total = tile_type_base × distance_multiplier.
Tile types have different base costs (Meadows low, Electric Storms high).
Distance multiplier grows with ring number (very high at ring 100).

Procedural generation (seeded):
Each new game uses a seed. Across seeds, the count of resource / special tiles per ring is fixed (fair progression); placement and topology vary so no two runs are identical.
Features like rivers must connect sensibly to existing water (e.g. a new river tile in ring 7 must connect to water already present—often a river in ring 6, which may in turn have connected back to an ocean tile in ring 5 when that ring first introduced water). When multiple adjacent water tiles exist, the generator may choose any valid connection.

Resource terrain added to base generation:
- **Coal patches**
- **Iron ore patches**
- **Copper ore patches**
- **Gold ore patches**
- **Aluminium ore patches**

Procgen map approach (ring-based, server deterministic):
1. **Ring recipe (JSON):** `src/lib/game/ringRecipe.json` defines `fallback` weights and per-`ring` overrides. Those weights are turned into **exact integer counts** per ring (ring size = 1 at center, then 6·n on ring n).
2. **Placement:** `src/lib/game/ringTerrainGen.ts` builds rings **outward from the origin** for a game `seed`, caching assignments so `terrainForTile(seed,q,r)` stays pure/deterministic.
3. **Rivers / seas:** `SEA` tiles prefer neighbors that already touch water on **inner rings**; `RIVER` tiles sprawl by BFS from that water frontier so new water **connects to existing water** when possible. Unsatisfiable river budget falls back to meadow.
4. **Ore veins (planned):** same-ring clustering for ores can layer on top of the multiset step (not required for the recipe pipeline).
5. Materialize only explored + frontier preview tiles in DB; unseen coords still resolve through the same generator.

Special tiles:
Habitable tiles (rare) – only places where Hab Domes (including the Primary Hab) can be dropped.


Buildings

All buildings except roads are dropped from orbit for a fixed Credit cost (same price anywhere on the map).
Key buildings:
Extractors (various resource types)
Mining Drill (resource extractor variant)
Coal Powerplant
Refineries (improve Credit conversion)
Additional Hab Domes (generate population for multipliers)
Primary Habitation Hub (unique central building on one habitable tile)
Expansion Beacon (required for map expansion)

Building rules (new):
- **Mining Drill**: can only be placed on coal/ore terrain tiles (coal, iron, copper, gold, aluminium). Produces **10 coal/turn**.
- Mining drill placement explicitly allows **any ore type** (coal, iron, copper, gold, aluminium).
- **Coal Powerplant**: build cost **1000 Credits + 20 coal**. Produces **1000 kW**.
- **Coal conversion**: after all building fuel/maintenance consumption is applied, excess coal converts at **1 Credit / 10 coal**.

Roads / tubes: Built on-site with local ground resources. Tiered (Stone → Concrete → Asphalt → Alloy). Most surface buildings (extractors, etc.) require a road/tube connection to the network (e.g. to shuttle pads / Hab Domes). If disconnected, they stop working—no partial output.

Primary Habitation Hub & Tech Tree

One Primary Habitation Hub (starts basic, placed on a habitable tile).
Upgraded with Credits + ground resources to increase Hab Level.
Tech tree is gated by Hab Level:
Higher Hab Level unlocks new rows/nodes in the tech tree.
Each tech node must still be purchased with Credits + resources.

Tech examples by Hab Level:
Low levels: basic efficiency, exploration throughput (more EP per click), early roads/tubes
Mid levels: better refineries, storm mitigation, Asphalt roads
High levels: global multipliers, map expansion unlock, exotic processing, longer offline caps

Hab Level also provides passive global production multipliers and population bonuses.

Resources
Ground (planet-side):

Stone, Coal, Iron Ore, Copper Ore, Gold Ore, Aluminium Ore, Concrete, Asphalt, Bio-Matter, Plasma Crystals, Exotic Ore

Orbital:

Credits (main currency)

All production rates are distance-independent.
Progression Loop

Drop initial buildings and reveal nearby tiles cheaply.
Build extractors → produce ground resources → earn Credits.
Spend Credits on EP clicks to expand the explored area (pushing through darkened previews into black void).
Upgrade Primary Habitation Hub → unlock new tech rows.
Buy powerful tech upgrades with Credits/resources.
Use new tech to expand faster, reveal more tiles, earn more Credits.
Late game: reach ring 100, unlock map expansions, push even further.

Technical Architecture (SvelteKit)

Frontend: Svelte 5 (runes), Tailwind, hex map renderer (Canvas/SVG for performance).
Client platform: Recent Chrome only—no legacy-browser support. WebGL2 and current platform APIs are assumed (e.g. texture arrays, no WebGL1 fallbacks).
Backend: Same SvelteKit server routes + Prisma + PostgreSQL.
Real-time: WebSocket for live Credit counters, map reveals, and resource updates.
Server-authoritative: All calculations, EP clicks, building drops, upgrades, and (when unlocked) offline catch-up handled on server. Client only displays state; server state always wins on reconnect.
Scope: Single-player runs. Leaderboards are optional and not a design priority.
Offline progression: Not active in a brand-new game. Unlocked via tech (e.g. ~10 minutes of simulated time away, extendable with later tech). Server applies catch-up on login when unlocked.
Map sync & storage: Lazy generation—persist tiles only when they are explored or on the preview frontier (bordering an explored tile). The server materializes preview tiles as unexplored records so EP requirements and UI stay authoritative; expanding exploration shifts the frontier and generates the next preview ring as needed. Chunked storage; keep data for explored tiles and any preview tiles the client has been sent (EP progress, buildings). Each tile has a stable ID from 0 at map center, spiraling outward. Transmit deltas (changes only), not full snapshots every tick. Simulation can be “close enough” (e.g. dropping fractional cycle accuracy is acceptable; resources are abundant).
Economy tick: Every 10 seconds, ground cargo shuttles to orbit and converts to Credits (discrete tick, server-validated).
Per-tick execution order:
1. Validate powered state (generation vs demand).
2. Run production from active buildings.
3. Apply upkeep/fuel costs (including coal consumption).
4. Convert eligible excess resources to Credits (including coal at 1:10).
5. Emit delta snapshot to client.
Anti-automation: Everything is validated server-side. If the client submits more than 100 actions in a 10-second window, reject that turn and roll the client back to the start of that window. Exploration stays pending until the server confirms sufficient Credits and acceptable rate; then state commits.

Key Design Rules

No distance penalties on production or building drop costs.
Exploration cost scales with distance + tile type (very expensive at outer rings).
Fog of war forces natural outward growth.
Primary Hab Level is the main progression gate for tech.
Pure idle satisfaction with active clicking for exploration and surges.
Mobile-friendly PWA ready.

This is the complete high-level plan for Xenotycoon. The game will feel like a spiritual successor to Post Apo Tycoon but set on an alien planet with orbital command, deep fog-of-war exploration, and clear progression through the Primary Habitation Hub.
Ready for the next phase whenever you are, Commander.
Just say what you want to dive into (detailed building list, exact EP formulas, UI layout, resource conversion rates, etc.). 🚀