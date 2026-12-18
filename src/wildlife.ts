import type { WoodlandScene } from './scenes'

type Tools = {
  g: CanvasRenderingContext2D
  path: (d: string, color: string, width?: number) => void
  disc: (x: number, y: number, r: number, color: string) => void
  ink: string
  wood: string
  stone: string
  reed: string
  gold: string
  line: string
}

// Keep the silhouette inside the same part of the print at every crop.
// The short cuts in each coat pick up the lighter ink of the distant hills.
export function wildlife(scene: WoodlandScene, tools: Tools) {
  const { g, path, disc, ink, wood, stone, reed, gold, line } = tools
  g.save()
  g.lineCap = 'round'
  g.lineJoin = 'round'
  switch (scene) {
    case 'moose':
      // Moose, broad palmate antlers, long muzzle and high withers.
      g.translate(438, 160)
      g.scale(0.96, 0.96)
      path(
        'M24 28L35 39L32 53L19 74L19 80L11 81L14 76L25 54L23 37ZM75 28L72 44L82 55L80 74L83 77L74 77L76 56L63 44L60 26Z',
        wood,
      )
      path(
        'M-22 9Q-23 5 -19 2L-9 -5L-4 -13L5 -16L3 -21Q11 -21 13 -15L21 -14Q31 -26 46 -21L63 -16L86 -14Q101 -13 98 6L96 17L99 26L95 24L92 34L96 49L96 68L99 73L90 74L91 68L89 52L84 42L78 30L71 18Q58 33 43 30L37 42L34 55L36 76L39 80H29L31 75L29 56L27 45L23 33L16 30L10 18L4 11L4 17L0 11L-1 2L-10 5L-13 11L-19 12Z',
        ink,
      )
      path('M-5 -12Q-14 -21 -16 -15L-6 -8M6 -14Q19 -16 22 -24Q10 -25 6 -18', ink)
      path(
        'M-1 -12 Q-12 -15 -15 -20 Q-31 -20 -36 -28L-42 -40Q-40 -42 -33 -33L-34 -49Q-31 -51 -28 -37Q-27 -36 -25 -51Q-22 -53 -22 -39L-17 -48Q-15 -48 -18 -34L-10 -40Q-8 -38 -13 -31Q-17 -26 -9 -21L-5 -29L-5 -18L3 -14Z',
        ink,
      )
      path(
        'M2 -12Q13 -21 13 -26Q14 -34 11 -39Q12 -42 17 -34Q19 -34 20 -46Q23 -48 24 -35Q26 -34 32 -47Q35 -48 32 -35L42 -44Q45 -44 37 -32L49 -37Q48 -23 25 -22Q12 -20 6 -10Z',
        ink,
      )
      path(
        'M-4 -12Q-8 -15 -9 -24M7 -14Q14 -22 8 -29M-20 6L-16 4M-13 6L-6 2M21 -12L33 -20L44 -20M18 -8L32 -17M21 -5L37 -17M22 1L39 -15M24 6L43 -14M26 12L38 -1M84 -12L93 -9L96 -4M85 -9L91 -6',
        stone,
        0.8,
      )
      disc(-6, -7, 1.1, gold)
      break
    case 'fox': {
      // The coat is the outside edge. Reserve dark ink for the points and feet.
      g.translate(463, 224)
      const russet = '#bb6037', shade = '#884129', copper = '#d77e46'
      path('M-28 -92Q-34 -104 -34 -121Q-21 -115 -16 -102L-13 -94Z', ink)
      path('M-30 -114L-25 -99L-18 -104Z', russet)
      path('M-26 -53L-20 -16L-26 -8H-12L-10 -48Z', wood)
      path('M-57 -84L-40 -89Q-29 -106 -11 -104L-6 -103Q1 -116 12 -122Q13 -106 7 -94Q9 -82 18 -74L13 -75C23 -64 42 -54 43 -27Q43 -7 24 -4L-8 -6L-16 -31Q-34 -48 -31 -69L-49 -77Z', russet)
      path('M-56 -84L-40 -89Q-27 -106 -9 -103L-22 -96L-15 -98L-25 -90L-22 -90L-37 -83Z', copper)
      path('M-7 -101Q3 -117 12 -122Q13 -108 7 -94L6 -107L1 -98Z', ink)
      path('M-7 -96Q-3 -105 7 -113L3 -96Z', shade)
      path('M-7 -96Q-2 -105 4 -108L-2 -97Z', gold)
      path('M-55 -83L-39 -83Q-24 -80 -12 -88L-16 -82L-7 -83L-16 -76Q-4 -67 -9 -53L-13 -58L-13 -43L-18 -47L-19 -35Q-34 -54 -31 -69L-49 -77Z', line)
      path('M-59 -86Q-57 -88 -51 -86L-54 -81Q-59 -82 -59 -86ZM-37 -88Q-33 -94 -26 -92Q-31 -86 -37 -88Z', ink)
      disc(-32, -90, 0.95, line)
      path('M-36 -94L-29 -96', shade, 1)
      path('M-18 -41L-12 -35L-9 -42L-6 -18L-10 -9H-19L-16 -16Z', ink)
      path('M-4 -14C-6 -46 24 -55 34 -35Q39 -21 26 -12Z', shade)
      path('M0 -23Q5 -47 24 -43Q2 -38 0 -23Z', copper)
      path('M3 -85L9 -76M2 -79L11 -67M1 -74L10 -61M5 -62L10 -55M14 -67L22 -58M18 -58L25 -51M23 -57L32 -46M-5 -54L-3 -46', gold, 1.1)
      // A single curved brush wraps around the haunch and covers the feet.
      path('M38 -45C58 -38 62 -12 43 -2C24 9 -23 8 -56 -14Q-36 -10 -15 -19C8 -28 36 -10 38 -45Z', shade)
      path('M40 -41C62 -19 44 -2 20 0Q-15 4 -56 -14Q-36 -10 -15 -19C9 -29 36 -8 40 -41Z', copper)
      path('M-56 -14Q-38 -10 -21 -17L-26 -12L-13 -14L-21 -9L-14 -6L-19 -5L-10 4Q-40 0 -56 -14Z', line)
      path('M-11 -16L1 -18M-9 -13L11 -16M-5 -10L18 -14M12 -10Q33 -12 40 -23M23 -8Q37 -11 41 -17M30 -7L38 -11', line, 0.85)
      break
    }
    case 'heron':
      // Long legs and their broken reflections in the shallows.
      g.translate(465, 214)
      path('M-8 -49L-2 -21L-4 14H-1L2 -20L-2 -51M5 -48L17 -20L10 16L13 16L21 -21L12 -50Z', ink)
      path('M-3 19L-8 22L0 24L-6 33M12 20L17 23L9 25L14 30', stone, 1.8)
      path('M-39 14Q-11 10 4 13M-12 17Q17 20 36 16M-41 20L-25 20M6 27H30M-20 23H5', line, 0.9)
      path('M-29 -115L-40 -114L-81 -119L-43 -122Q-35 -132 -22 -125Q-11 -125 4 -129L-14 -122L9 -120Q-14 -117 -16 -118Q-10 -108 -22 -92Q-30 -81 -9 -79Q10 -95 39 -75L69 -50L55 -53L64 -46L47 -49L55 -42L29 -47Q10 -37 -16 -48L-29 -43L-26 -51L-34 -47L-31 -56Q-47 -72 -30 -95Q-14 -119 -29 -115Z', ink)
      path('M-77 -119L-43 -121L-35 -118L-42 -116Z', gold)
      path('M-43 -121Q-33 -131 -22 -123L-33 -123L-27 -119L-36 -118Z', line)
      disc(-35, -121, 2.3, ink)
      disc(-35, -121, 1.1, gold)
      path('M-26 -115C-8 -110 -58 -76 -29 -56L-31 -65L-22 -54L-25 -66L-18 -63Q-36 -79 -26 -94Q-13 -112 -26 -115Z', line)
      path('M-16 -74Q4 -96 40 -71L58 -55L45 -60L50 -54L34 -60L38 -55Q13 -58 -11 -67Z', stone)
      path('M-14 -75Q3 -92 31 -75Q8 -83 -14 -75Z', reed)
      path('M-8 -73L9 -78M-6 -70L20 -74M0 -67L24 -70M12 -65L32 -67M23 -63L40 -63M38 -61L53 -54M-28 -117Q-18 -118 -15 -109M-27 -124L-15 -122', reed, 0.95)
      path('M-16 -65L-2 -57M-12 -65L3 -57M-5 -64L7 -58M7 -61L18 -56M16 -59L25 -54', stone, 1)
      break
    case 'owl':
      // A horned owl on an overhanging, lichen-covered bough.
      path('M720 140L646 171L586 180L547 194L497 202L453 201L418 195L395 184L370 181L395 187L413 198L438 207L407 206L389 212L414 209L471 217L533 215L594 202L656 198L720 184Z', ink)
      path('M561 193L595 183L644 174M572 195L624 183M540 203L573 198M536 205L514 209M433 204L477 211M465 212L489 213', stone, 1.3)
      path('M421 198L404 181L399 160L407 179L432 199M589 186L625 153L640 124L630 154L614 179Z', ink)
      g.translate(480, 199)
      path('M-15 -24L1 24L11 24L14 17L19 21L30 20L18 -25Z', ink)
      path('M-27 -92L-34 -117Q-18 -113 -11 -108Q1 -111 14 -108L32 -118L27 -96Q33 -80 24 -69Q44 -36 24 -4L22 3L-4 1L-20 -6Q-40 -31 -24 -68Q-35 -80 -27 -92Z', ink)
      path('M-25 -97Q-12 -105 0 -94Q13 -106 24 -98Q31 -83 15 -72L0 -66Q-29 -73 -25 -97Z', stone)
      path('M-29 -107Q-12 -99 -2 -93L0 -86L5 -96Q16 -99 27 -108L19 -97Q25 -81 12 -80Q3 -81 0 -77Q-6 -84 -15 -81Q-24 -84 -20 -96Z', ink)
      for (const x of [-12, 12]) {
        disc(x, -90, 6.2, gold)
        disc(x, -90, 3.9, ink)
        disc(x - 1, -92, 0.95, line)
      }
      path('M-3 -82L0 -74L3 -83L0 -85Z', gold)
      path('M-25 -101Q-15 -97 -3 -90M25 -102L4 -91M-25 -87Q-21 -75 -8 -76M22 -84Q18 -76 9 -75', reed, 1)
      path('M-16 -64Q-23 -38 -11 -15L-17 -19L-19 -14L-23 -23L-27 -25Q-32 -50 -16 -64M12 -65Q23 -41 12 -14L20 -19L23 -12Q40 -44 12 -65', stone)
      for (let i = 0; i < 5; i++) {
        const y = -62 + i * 9
        for (const x of i % 2 ? [-9, 0, 9] : [-5, 5]) {
          path(`M${x - 3} ${y}l3 4l3 -4l-3 7Z`, i === 0 ? line : reed)
        }
      }
      path('M-19 -53L-20 -34M-22 -51L-23 -31M-25 -45L-24 -28M19 -54L22 -31M22 -56L26 -37M25 -55L28 -42', ink, 1.3)
      for (const x of [-12, 6]) {
        for (let i = 0; i < 3; i++) path(`M${x + 3 * i} 5q-2 -8 2 -7`, gold, 1.8)
      }
      break
    case 'hare':
      g.translate(467, 229)
      path('M-20 -22Q-2 -34 23 -30L24 -6L-2 -2L-30 -3Q-37 -7 -27 -10Z', wood)
      path('M32 -26Q56 -47 52 -28Q49 -16 34 -14Z', line)
      path('M-23 -66Q-36 -64 -46 -69L-51 -75Q-49 -82 -40 -88Q-36 -95 -28 -95C-38 -106 -39 -136 -32 -138Q-22 -137 -18 -97C-13 -128 3 -140 8 -135Q16 -124 -9 -93Q-3 -85 -9 -72L12 -69Q34 -66 40 -34Q44 -13 31 -4L-6 3L-25 3Q-30 0 -23 -4L-9 -9L-13 -22L-25 -9L-32 2L-47 3Q-51 -2 -41 -5L-28 -26Q-37 -36 -31 -47Z', ink)
      path('M-29 -102Q-35 -119 -32 -131Q-27 -120 -26 -102M-15 -99Q-9 -120 5 -131Q6 -123 -15 -99Z', reed)
      path('M-32 -65Q-17 -71 -15 -80Q-14 -69 -24 -61L-22 -55L-29 -43L-30 -31L-34 -47Z', reed)
      path('M-50 -76L-40 -71L-33 -72L-40 -68L-46 -71Z', line)
      path('M-49 -74L-66 -78M-49 -73L-69 -72M-47 -72L-62 -67', ink, 0.7)
      path('M-40 -85L-34 -89L-26 -89M-9 -76L-17 -64M-8 -71L-17 -59M-4 -69L-14 -57M-8 -39Q1 -65 21 -57M-4 -38Q9 -60 25 -51M-1 -39Q10 -55 20 -51M27 -56L36 -42M24 -59L30 -53M-12 -13L13 -14M-3 -18L13 -18M-18 -26L-26 -17', stone, 1.1)
      disc(-34, -83, 2.5, gold)
      disc(-34, -83, 1.35, ink)
      break
    case 'bear':
      // A low, heavy brow ahead of the shoulder hump. Both ears break the skyline.
      g.translate(435, 236)
      path('M-34 -42L-34 -20L-50 -5Q-55 -4 -54 1H-41L-20 -16L-10 -40ZM6 -41Q6 -27 17 -18L5 -8Q-1 -7 0 -2H14L32 -17L31 -42Z', wood)
      path('M-63 -51L-54 -58Q-49 -73 -34 -73L-24 -72Q-8 -91 13 -82Q22 -78 32 -78C55 -78 61 -62 55 -46Q50 -32 53 -20L55 -6H36Q35 -11 42 -13L29 -36Q15 -28 -8 -33L-14 -15L-19 0H-36Q-36 -5 -29 -7Q-25 -24 -33 -38L-38 -43Q-43 -45 -49 -42L-57 -40Q-64 -43 -63 -51Z', ink)
      disc(-43, -72, 5.3, ink)
      disc(-29, -71, 6.2, ink)
      path('M-33 -71Q-30 -79 -25 -72Q-29 -74 -33 -69ZM-62 -51L-53 -57Q-51 -54 -45 -55Q-49 -45 -57 -43Z', wood)
      path('M-64 -51Q-62 -54 -57 -52Q-57 -48 -62 -47Z', ink)
      disc(-49, -60, 1.25, gold)
      path('M-51 -64L-46 -66M-56 -51L-53 -53M-55 -49L-51 -52M-39 -48Q-34 -49 -31 -56M-23 -68Q-16 -78 -6 -79M-21 -64Q-10 -78 0 -78M-19 -60L-4 -74M-17 -57L-6 -68M-14 -55L-10 -60M24 -74Q42 -76 50 -65M34 -71Q44 -70 50 -60M24 -51Q29 -64 40 -64M28 -49L37 -59M30 -46L36 -53M-5 -38L6 -36', stone, 1.05)

      // The cub looks up, with a shorter snout, rounder skull and larger ears.
      g.translate(89, -8)
      path('M-15 -18L-15 -10L-21 -4Q-24 -4 -24 0H-17L-7 -11L-2 -20ZM4 -20L9 -9L4 -5Q1 -4 1 -1H8L16 -10L16 -19Z', wood)
      path('M-26 -32L-21 -33Q-16 -42 -6 -37L-1 -35C8 -41 24 -37 25 -26Q26 -21 23 -15L25 -3H15Q14 -6 18 -7L11 -16Q4 -12 -4 -15L-7 0H-16Q-16 -3 -12 -4L-13 -16L-16 -22L-23 -24Q-27 -26 -26 -32Z', ink)
      disc(-16, -37, 3.7, ink)
      disc(-5, -36, 4.3, ink)
      path('M-8 -36Q-6 -41 -3 -37L-7 -35ZM-25 -31L-20 -32L-18 -29L-21 -26Q-25 -26 -25 -31Z', wood)
      disc(-25.5, -31.4, 1.9, ink)
      disc(-17, -32, 1, gold)
      path('M-23 -29L-21 -30M-14 -24L-10 -26M-5 -27L1 -33M-4 -24L3 -31M-2 -23L2 -27M8 -34Q18 -35 21 -27M11 -21L16 -26M13 -20L16 -23', stone, 0.9)
      break
  }
  g.restore()
}
