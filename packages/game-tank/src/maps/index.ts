import type { ArenaMapDefinition } from '../map/parseTextMap'

const COMMON_SPAWNS: Array<[number, number]> = [
  [2, 2],
  [29, 2],
  [2, 21],
  [29, 21],
  [15, 2],
  [15, 21],
  [2, 11],
  [29, 11],
]

/**
 * 32×24 开阔掩体图：视野通透，适合快速交火与走位预判
 */
export const OPEN_MAP: ArenaMapDefinition = {
  id: 'open',
  name: '开阔平原 (Open)',
  description: '视野开阔，散布对称砖墙掩体与少量钢柱，适合正面火力与躲弹博弈。',
  spawnBlocks: COMMON_SPAWNS,
  lines: [
    'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
    'T..............................T',
    'T..............................T',
    'T..............................T',
    'T....BBB......TTTT......BBB....T',
    'T....B..................B......T',
    'T....B...FF..........FF.B......T',
    'T........FF..........FF........T',
    'T..............................T',
    'T......BB....BBBBBB....BB......T',
    'T......BB..............BB......T',
    'T............FF..FF............T',
    'T............FF..FF............T',
    'T......BB..............BB......T',
    'T......BB....BBBBBB....BB......T',
    'T..............................T',
    'T........FF..........FF........T',
    'T......B.FF..........FF...B....T',
    'T......B..................B....T',
    'T....BBB......TTTT......BBB....T',
    'T..............................T',
    'T..............................T',
    'T..............................T',
    'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
  ],
}

/**
 * 32×24 砖墙迷宫图：大量可破坏街区，考验 BFS 绕后与轰墙开路策略
 */
export const MAZE_MAP: ArenaMapDefinition = {
  id: 'maze',
  name: '街区巷战 (Maze)',
  description: '密集砖墙走廊与十字路口，可打穿砖墙开辟奇袭路线。',
  spawnBlocks: COMMON_SPAWNS,
  lines: [
    'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
    'T..............................T',
    'T.....BB................BB.....T',
    'T.....BB...BBBB..BBBB...BB.....T',
    'T..........B........B..........T',
    'T...BBBB...B..TTTT..B...BBBB...T',
    'T...B......B........B......B...T',
    'T...B..FF.....BBBB.....FF..B...T',
    'T......FF.....BBBB.....FF......T',
    'T.....BBBB............BBBB.....T',
    'T........B...BB..BB...B........T',
    'T........B...BB..BB...B........T',
    'T........B...BB..BB...B........T',
    'T........B...BB..BB...B........T',
    'T.....BBBB............BBBB.....T',
    'T......FF.....BBBB.....FF......T',
    'T...B..FF.....BBBB.....FF..B...T',
    'T...B......B........B......B...T',
    'T...BBBB...B..TTTT..B...BBBB...T',
    'T..........B........B..........T',
    'T.....BB...BBBB..BBBB...BB.....T',
    'T.....BB................BB.....T',
    'T..............................T',
    'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
  ],
}

/**
 * 32×24 混合战术图：含河流远程对射带、森林潜伏带与钢墙要塞
 */
export const MIXED_MAP: ArenaMapDefinition = {
  id: 'mixed',
  name: '战术流域 (Mixed)',
  description: '兼具河流阻隔（子弹可跨河射击）、中央大片森林伏击区与钢墙掩体。',
  spawnBlocks: COMMON_SPAWNS,
  lines: [
    'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
    'T..............................T',
    'T..............................T',
    'T....BBB................BBB....T',
    'T....B....RRRR....RRRR....B....T',
    'T....B....................B....T',
    'T.......TT...FFFFFF...TT.......T',
    'T.......TT...FFFFFF...TT.......T',
    'T.....BBBB............BBBB.....T',
    'T..........BB......BB..........T',
    'T.....RR...BB..TT..BB...RR.....T',
    'T.....RR.......TT.......RR.....T',
    'T.....RR.......TT.......RR.....T',
    'T.....RR...BB..TT..BB...RR.....T',
    'T..........BB......BB..........T',
    'T.....BBBB............BBBB.....T',
    'T.......TT...FFFFFF...TT.......T',
    'T.......TT...FFFFFF...TT.......T',
    'T....B....................B....T',
    'T....B....RRRR....RRRR....B....T',
    'T....BBB................BBB....T',
    'T..............................T',
    'T..............................T',
    'TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT',
  ],
}

export const BUILTIN_MAPS: Record<string, ArenaMapDefinition> = {
  open: OPEN_MAP,
  maze: MAZE_MAP,
  mixed: MIXED_MAP,
}

export function getMapDefinition(mapId?: string): ArenaMapDefinition {
  if (mapId && BUILTIN_MAPS[mapId]) {
    return BUILTIN_MAPS[mapId]
  }
  return MIXED_MAP
}
