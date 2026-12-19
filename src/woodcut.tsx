import { memo, useLayoutEffect, useRef } from 'react'
import type { ThemeMode } from './contract'
import type { WoodlandScene } from './scenes'
import { wildlife } from './wildlife'

// Sky, light source and landscape inks, from the darkest silhouette to the farthest peak.
const prints = {
  moose: {
    seed: 802, sun: [340, 79, 36], light: '#d7a47e', dark: '#dbae86',
    sky: ['#33382f', '#535a49', '#a29973'], paper: ['#d7d7c5', '#e8dfca', '#f0dfbd'],
    night: ['#1c211c', '#252c24', '#364234', '#46503f', '#525e4b', '#676e58', '#81816a'],
    day: ['#3e4637', '#59644e', '#737f65', '#818b6e', '#939e81', '#a9ad91', '#cbc6a9'],
  },
  fox: {
    seed: 976, sun: [333, 107, 46], light: '#d98757', dark: '#efbc89',
    sky: ['#423939', '#a06c55', '#e1ae79'], paper: ['#e3ccbb', '#f5ddbe', '#ffe6b5'],
    night: ['#251f1e', '#392d26', '#513b34', '#694c3d', '#8b5b46', '#a77554', '#bc8963'],
    day: ['#47302a', '#674739', '#885841', '#a16e53', '#b28264', '#c99d75', '#ddb48a'],
  },
  heron: {
    seed: 1511, sun: [351, 84, 31], light: '#d69e79', dark: '#ecd8ac',
    sky: ['#25393d', '#65817d', '#d4b998'], paper: ['#b5d0cc', '#dadfcd', '#fff0ce'],
    night: ['#162529', '#253738', '#364f4c', '#4f6762', '#63807a', '#819589', '#a9b19b'],
    day: ['#283e3e', '#45605e', '#577370', '#728d85', '#8da89d', '#a8b8a8', '#c0c9b6'],
  },
  owl: {
    seed: 409, sun: [348, 76, 33], light: '#fff1ca', dark: '#f0d7aa',
    sky: ['#252536', '#514d63', '#b28d8e'], paper: ['#aaa5be', '#d4c4ca', '#f9dcbf'],
    night: ['#191a24', '#272736', '#353347', '#48465c', '#615870', '#796880', '#96818d'],
    day: ['#302d40', '#49435b', '#605774', '#817590', '#9688a0', '#aa9cb0', '#c6aec0'],
  },
  hare: {
    seed: 3015, sun: [358, 93, 38], light: '#dda34d', dark: '#f6d897',
    sky: ['#42473c', '#9b895a', '#dfab6f'], paper: ['#d6d7bd', '#f3dfad', '#ffecbb'],
    night: ['#24251a', '#343422', '#494833', '#696541', '#827847', '#aa8d51', '#bb9d60'],
    day: ['#3e3e26', '#595b32', '#717044', '#8b864d', '#ab9c5a', '#c7ad6c', '#d2be7d'],
  },
  bear: {
    seed: 2213, sun: [365, 78, 28], light: '#dfa478', dark: '#e9ae88',
    sky: ['#2e3747', '#637485', '#cea994'], paper: ['#b8cbd5', '#e6ddd2', '#f6d2b1'],
    night: ['#171e25', '#242f39', '#34434e', '#455660', '#586a75', '#6b8292', '#93a2af'],
    day: ['#2c3c45', '#405463', '#5a717b', '#728890', '#879da5', '#a2b5bf', '#bfced1'],
  },
} as const

function paint(c: HTMLCanvasElement, theme: ThemeMode, scene: WoodlandScene, narrow: boolean, thumbnail: boolean) {
  const g = c.getContext('2d', { willReadFrequently: true })!,
    w = 720,
    h = 290
  const light = theme === 'light' || theme === 'mist'
  const print = prints[scene]
  let seed: number = print.seed
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const between = (x: number, y: number) => x + (y - x) * rand()
  const scale = thumbnail ? 0.5 : 2
  c.width = w * scale
  c.height = h * scale
  g.scale(scale, scale)
  const [ink, wood, forest, stone, hill, slope, peak] = light ? print.day : print.night
  const reed = scene === 'moose' ? (light ? '#7e8564' : '#798363') : slope
  const gold = light ? '#bf815a' : '#d4a27f'
  const line = light ? (theme === 'mist' ? '#eef2f3' : '#f0ede4') : scene === 'moose' ? '#aaa88a' : '#e4d8b9'
  function path(s: string, color: string, stroke = 0) {
    const p = new Path2D(s)
    if (stroke) {
      g.strokeStyle = color
      g.lineWidth = stroke
      g.stroke(p)
    } else {
      g.fillStyle = color
      g.fill(p)
    }
  }
  function rule(x: number, y: number, xx: number, yy: number, color: string, width: number) {
    g.strokeStyle = color
    g.lineWidth = width
    g.beginPath()
    g.moveTo(x, y)
    g.lineTo(xx, yy)
    g.stroke()
  }
  function disc(x: number, y: number, r: number, color: string) {
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.fillStyle = color
    g.fill()
  }
  function pine(x: number, y: number, H: number, color: string, detail = false) {
    g.save()
    g.translate(x, y)
    g.scale(H / 100, H / 100)
    if (thumbnail || H < 24) {
      path('M0 -100L9 -57L6 -58L11 -34L8 -36L15 -10L1 -13L1 0H-1V-13L-15 -9L-9 -34L-12 -33L-5 -62L-8 -57Z', color)
      g.restore()
      return
    }
    const a = between(0.07, 0.15),
      tilt = between(-0.035, 0.035)
    g.transform(1, 0, tilt, 1, 0, 0)
    path('M-1.1 0L0 -100L1.1 0Z', color)
    const count = detail ? 53 : 21
    for (let i = 0; i < count; i++) {
      const v = (i + 1) / count,
        t = -100 + v * between(76, 90)
      for (const dir of [-1, 1]) {
        const len = (2 + (t + 100) * a) * between(0.52, 1.24),
          sweep = len * between(0.15, 0.82)
        const p = new Path2D()
        p.moveTo(0, t - between(2, 6))
        for (let j = 0; j < 9; j++) {
          p.lineTo(dir * len * (j / 9), t + (sweep * j) / 9 - between(-0.5, 3) * (1 - j / 10))
        }
        p.lineTo(dir * len, t + sweep - between(0.1, 2))
        for (let j = 10; j > 0; j--) {
          p.lineTo(dir * len * (j / 10 - 0.08), t + (sweep * j) / 10 + between(-0.2, 3.5))
        }
        p.lineTo(0, t + 1)
        g.fillStyle = color
        g.fill(p)
        if (detail && rand() < 0.46) {
          g.globalAlpha = 0.34
          rule(0, t - 2, dir * len * 0.9, t + sweep - 1, stone, 0.35)
          g.globalAlpha = 1
        }
      }
    }
    if (detail) {
      rule(-0.45, 0, -0.15, -85, stone, 0.32)
    }
    g.restore()
  }
  const sky = g.createLinearGradient(0, 0, 0, 211)
  const [zenith, middle, horizon] = light ? print.paper : print.sky
  sky.addColorStop(0, zenith)
  sky.addColorStop(0.48, middle)
  sky.addColorStop(1, horizon)
  g.fillStyle = sky
  g.fillRect(0, 0, w, h)
  for (let i = 0; i < (scene === 'owl' ? 170 : 50); i++) {
    const x = rand() * w,
      y = rand() * 120
    g.globalAlpha = between(0.25, 0.95)
    disc(x, y, between(0.3, 0.95), light ? wood : line)
    if (i % 9 === 0) {
      rule(x - 2.7, y, x + 2.7, y, line, 0.65)
      rule(x, y - 3.5, x, y + 3.5, line, 0.6)
    }
  }
  g.globalAlpha = 1
  // Move the light into the mobile crop without moving the animal into the type.
  const [sx, sy, radius] = print.sun
  const sunX = narrow ? 437 : sx
  const sunY = narrow ? 49 : sy
  const r = narrow ? 25 : radius
  g.save()
  g.beginPath()
  g.arc(sunX, sunY, r, 0, 2 * Math.PI)
  if (scene === 'owl') {
    // Cut a crescent out of the disc, keeping the actual sky behind it.
    g.clip()
    g.moveTo(sunX + 1.43 * r, sunY - r * 0.25)
    g.arc(sunX + 0.43 * r, sunY - r * 0.25, r, 0, 2 * Math.PI)
  }
  g.clip('evenodd')
  g.fillStyle = light ? print.light : print.dark
  g.fillRect(sunX - r, sunY - r, r * 2, r * 2)
  for (let i = 0; i < 850; i++) {
    g.globalAlpha = rand() * 0.32
    disc(sunX + between(-r, r), sunY + between(-r, r), between(0.1, 0.7), line)
  }
  g.restore()
  for (let i = 0; i < 75; i++) {
    const x = between(40, 695),
      y = between(75, 155),
      len = between(8, 105)
    g.globalAlpha = between(0.07, 0.34)
    path(`M${x} ${y}l${len} ${between(-1, 1)} l${-len * 0.54} ${-between(0.2, 2)}Z`, line)
  }
  g.globalAlpha = 1
  // Geometric ridges softened with several scales of broken ink.
  function ridge(points: number[][], color: string, rough: number, trees = 0, hatch = false) {
    const ys: number[] = []
    let j = 1
    for (let x = 0; x <= w; x++) {
      while (x > points[j][0]) j++
      const [a, b] = points[j - 1],
        [u, v] = points[j]
      const y =
        b +
        ((v - b) * (x - a)) / (u - a) +
        rough * (Math.sin(x * 0.18) + Math.sin(x * 0.41) * 0.75 + between(-1, 1))
      ys.push(y)
    }
    g.beginPath()
    g.moveTo(0, h)
    ys.forEach((y, x) => g.lineTo(x, y))
    g.lineTo(w, h)
    g.closePath()
    g.fillStyle = color
    g.fill()
    if (hatch) {
      g.save()
      g.clip()
      for (let i = 0; i < 1100; i++) {
        const x = Math.floor(rand() * w),
          y = ys[x] + rand() * 34
        if (ys[x + 4] > ys[x] && rand() < 0.85) continue
        g.globalAlpha = between(0.07, 0.4)
        rule(x, y, x - between(2, 20), y + between(2, 14), line, between(0.3, 1.4))
      }
      g.restore()
    }
    if (trees)
      for (let x = 0; x < w; x += Math.max(1, Math.floor(between(1, trees * 0.11)))) {
        pine(x, ys[x] + 4, between(trees * 0.28, trees), color)
      }
  }
  switch (scene) {
    case 'moose':
      ridge([[0, 95],[165, 95],[204, 114],[232, 102],[289, 126],[315, 118],[348, 132],[403, 105],[439, 113],[515, 82],[580, 120],[720, 63]], peak, 1.05, 0, true)
      ridge([[0, 141],[101, 91],[155, 120],[202, 102],[224, 125],[249, 116],[295, 145],[364, 167],[438, 137],[455, 142],[551, 103],[619, 116],[720, 83]], slope, 1.2, 0, true)
      ridge([[0, 116],[145, 99],[183, 129],[205, 127],[309, 176],[350, 183],[404, 167],[540, 137],[673, 68],[720, 65]], hill, 1.25, 14)
      ridge([[0, 116],[160, 139],[236, 155],[288, 181],[327, 190],[421, 177],[560, 155],[623, 132],[720, 119]], stone, 0.9, 21)
      ridge([[0, 132],[185, 159],[271, 193],[361, 194],[460, 187],[537, 175],[720, 117]], forest, 0.35, 12)
      break
    case 'fox':
      ridge([[0,85],[192,115],[288,130],[415,110],[529,68],[600,90],[720,30]], peak, 0.72, 0, true)
      ridge([[0,68],[158,97],[313,145],[412,158],[532,112],[720,81]], slope, 0.55, 10)
      ridge([[0,122],[182,93],[271,121],[369,161],[534,186],[720,157]], hill, 0.54, 12)
      ridge([[0,187],[231,157],[375,188],[512,158],[627,131],[720,83]], stone, 0.6, 18)
      ridge([[0,121],[176,138],[304,184],[396,207],[522,217],[720,154]], forest, 0.85, 21)
      break
    case 'heron':
      ridge([[0,77],[157,100],[236,149],[272,133],[328,155],[402,126],[481,137],[598,89],[720,120]], peak, 0.95, 0, true)
      ridge([[0,103],[160,123],[321,165],[425,151],[491,128],[562,116],[720,66]], slope, 0.9, 9)
      ridge([[0,124],[203,144],[300,171],[416,182],[555,154],[720,91]], hill, 0.76, 16)
      ridge([[0,122],[237,160],[349,183],[456,184],[624,127],[720,152]], stone, 0.4, 8)
      for (let i = 0; i < 60; i++) {
        const x = between(60, 487), y = between(157, 188)
        g.globalAlpha = between(0.02, 0.17)
        rule(x, y, x + between(25, 217), y, line, between(0.5, 3))
      }
      g.globalAlpha = 1
      ridge([[0,151],[157,154],[335,191],[465,193],[548,181],[720,125]], forest, 0.4, 10)
      break
    case 'owl':
      ridge([[0,120],[206,101],[332,168],[410,141],[492,156],[624,91],[720,85]], slope, 0.76, 0, true)
      ridge([[0,91],[274,163],[342,180],[470,164],[624,125],[720,36]], hill, 0.8, 10)
      ridge([[0,148],[202,119],[329,194],[413,177],[505,164],[720,103]], stone, 0.7, 23)
      ridge([[0,135],[114,102],[236,196],[366,216],[461,214],[582,163],[720,73]], forest, 1, 22)
      for (let x = 20; x < w; x += between(3, 8)) {
        pine(x, 255, between(32, 67) + Math.abs(x - 408) * 0.21, wood)
      }
      break
    case 'hare':
      ridge([[0,105],[180,121],[281,148],[368,139],[509,108],[720,87]], peak, 0.35, 0, true)
      ridge([[0,112],[211,119],[313,142],[379,156],[530,178],[720,135]], slope, 0.51, 8)
      ridge([[0,100],[168,171],[267,178],[388,161],[534,135],[720,118]], hill, 0.35, 6)
      ridge([[0,180],[176,146],[255,150],[376,182],[522,192],[720,181]], stone, 0.3, 0, true)
      // Wind-swept meadow, with rows bending around the hill.
      path('M0 167Q206 228 349 196T720 174V290H0Z', slope)
      for (let i = 0; i < 2300; i++) {
        const x = between(72, 700)
        const y = 205 - (x - 245) * 0.081 + between(0, 61)
        g.globalAlpha = between(0.1, 0.55)
        rule(x, y, x + between(1, 7), y - between(1, 7), rand() > 0.29 ? stone : line, 0.85)
      }
      g.globalAlpha = 1
      path('M0 164Q226 176 426 219L720 198V290H0Z', forest)
      break
    case 'bear':
      ridge([[0,112],[137,64],[182,89],[267,46],[301,93],[315,85],[371,132],[487,84],[545,37],[588,76],[631,55],[720,86]], peak, 1.3, 0, true)
      const snow = light ? '#f7f1e7' : '#d0d1c2'
      path('M205 80L267 45L300 93L268 66L275 80L251 64L236 79L242 68ZM488 84L545 36L588 76L554 58L568 81L541 55L529 75L531 57Z', snow)
      ridge([[0,126],[233,112],[258,92],[333,132],[381,117],[400,126],[484,85],[525,105],[577,83],[720,129]], slope, 1.25, 0, true)
      ridge([[0,93],[209,106],[302,171],[376,159],[468,141],[558,122],[720,59]], hill, 0.9, 10)
      ridge([[0,146],[231,123],[337,177],[420,190],[532,155],[720,118]], stone, 0.42, 18)
      ridge([[0,111],[226,169],[333,190],[457,189],[558,163],[720,104]], forest, 0.51, 14)
      break
  }
  if (scene === 'moose' || scene === 'heron' || scene === 'bear') {
    // Reflections and high, horizontal glints on the water.
    // Keep the far shore clear of both bears' profiles.
    const waterline = scene === 'bear' ? 177 : 195
    const lake = g.createLinearGradient(0, waterline - 1, 0, 290)
    lake.addColorStop(0, scene === 'moose' ? (light ? '#d6ceb2' : '#88886b') : peak)
    lake.addColorStop(1, scene === 'moose' ? (light ? '#8d9982' : '#384337') : stone)
    g.fillStyle = lake
    g.fillRect(0, waterline, w, h - waterline + 1)
    for (let i = 0; i < 1120; i++) {
      const x = between(8, 589),
        y = between(waterline, 290)
      g.globalAlpha = between(0.08, 0.64)
      rule(x, y, x + between(0.5, 33), y, rand() > 0.46 ? line : stone, between(0.3, 1.4))
    }
    for (let i = 0; i < 100; i++) {
      const x = sunX + between(-16, 16) + between(-19, 19),
        y = between(waterline + 2, 265)
      g.globalAlpha = between(0.24, 0.92)
      rule(x - 2, y, x + between(1, 14), y, rand() < 0.5 ? gold : '#e3c5a2', between(0.28, 1.25))
    }
    g.globalAlpha = 1
    path('M0 204L274 204L240 199L211 192L150 180L0 172Z', wood)
    path(scene === 'bear' ? 'M720 143L575 178L543 184L720 199Z' : 'M720 143L557 185L516 194L468 198L720 199Z', wood)
    for (let i = 0; i < 78; i++) {
      const x = rand() * 246
      pine(x, 201 - rand() * 4, between(12, 24 + Math.pow((260 - x) / 270, 1.8) * 115), wood)
    }
    for (let i = 0; i < 37; i++) {
      const x = between(scene === 'moose' ? 530 : 554, 720)
      pine(x, 193, between(27, 68), wood)
    }
  }
  if (scene !== 'owl' && scene !== 'hare') {
    for (const [x, y, s] of narrow
      ? [
          [515, 70, 0.76],
          [533, 60, 0.65],
          [543, 75, 0.55],
        ]
      : [
          [230, 65, 1],
          [252, 78, 0.76],
          [266, 57, 0.55],
          [398, 65, 0.7],
          [414, 54, 0.5],
        ]) {
      g.save()
      g.translate(x, y)
      g.scale(s, s)
      path('M-9 -3Q-4 -3 0 1Q5 -4 10 -4Q2 -1 0 4Q-4 -1 -9 -3', ink)
      g.restore()
    }
  }

  // Frame each view with nearby vegetation, keeping the middle distance open.
  path('M0 222L77 226L106 231L167 237L200 245L244 252L281 266L320 278L395 290H0Z', wood)
  if (scene !== 'hare') {
    for (const [x, y, H] of [
      [97, 232, 155],
      [134, 238, 103],
      [164, 240, 145],
      [198, 247, 88],
      [215, 252, 112],
      [242, 258, 58],
      [252, 262, 47],
    ])
      pine(x, y, H, wood, true)
  }
  if (scene === 'heron') {
    path('M530 253L554 246L621 232L720 210V290H440Z', wood)
    for (let i = 0; i < 48; i++) {
      const x = between(549, 740)
      const y = between(104, 240) - (x - 550) * 0.25
      const bend = between(-27, 17)
      const color = rand() < 0.45 ? forest : ink
      path(`M${x} 262Q${x + bend * 0.3} 198 ${x + bend} ${y}`, color, between(0.9, 2.2))
      if (i % 3 === 0) {
        g.lineCap = 'round'
        rule(x + bend, y + 3, x + bend * 0.85, y + 23, color, 5)
        g.lineCap = 'butt'
      }
      path(`M${x} 256q-15 -58 -40 -69q25 6 40 69`, color)
    }
  } else if (scene === 'hare' || scene === 'fox') {
    path('M205 261Q463 208 518 221T720 147V290H150Z', wood)
    if (scene === 'fox') {
      // Stagger the forks so each tree has its own silhouette.
      path('M594 125Q569 100 555 77L526 62L552 72L533 35L562 78L594 114ZM550 70L550 46L553 74ZM585 81L595 64L604 43L597 66L586 89Z', wood)
      path('M645 163L608 125L581 112L607 121L600 94L613 122L645 152ZM629 76L610 50L599 15L613 49L629 66ZM633 94L658 61L666 18L663 58L691 32L661 67L634 106Z', ink)
      path('M695 144L673 116L652 110L672 113L660 85L678 115L697 134ZM691 101L709 70L722 59L708 76L691 110Z', wood)
      for (const [x, lean, size] of [[571, 42, 9], [617, 28, 16], [684, 13, 20]]) {
        g.save()
        g.translate(x, 0)
        g.transform(1, 0, lean / 238, 1, 0, 0)
        const trunk = `M-2 0H${size * 0.5}L${size * 0.6} 90L${size} 236H-6L-2 164L-4 78Z`
        path(trunk, wood)
        g.clip(new Path2D(trunk))
        path(`M${size * 0.35} 0L${size * 0.58} 196L-3 236H${size}V0Z`, ink)
        for (let i = 0; i < 58; i++) {
          const y = between(0, 216)
          const left = rand() < 0.62
          const start = left ? -6 : size
          const end = between(0, size * 0.56)
          rule(start, y, end, y - (left ? 2 : -2), rand() < 0.2 ? hill : left ? ink : forest, between(0.5, 2.6))
        }
        g.restore()
      }
      // Copper leaves gather around the branch tips.
      for (const [cx, cy] of [[537, 45], [532, 66], [601, 34], [593, 107], [664, 31], [680, 47], [652, 102], [708, 65]]) {
        for (let i = 0; i < 8; i++) {
          g.save()
          g.translate(cx + between(-15, 15), cy + between(-16, 13))
          g.rotate(between(-0.9, 0.9))
          path('M-5 3Q-2 -3 5 -3Q3 3 -5 3Z', rand() < 0.3 ? gold : hill)
          g.restore()
        }
      }
    }
  } else {
    path('M350 281L390 268L415 248L453 239L498 237L507 233L605 207L720 188V290H270Z', wood)
    for (const [x, y, H] of [
      [scene === 'bear' ? 566 : 539, 221, 86],
      [562, 225, 153],
      [587, 220, 119],
      [620, 214, 189],
      [650, 225, 140],
      [679, 212, 226],
      [711, 217, 160],
    ])
      pine(x, y, H, wood, true)
    for (const [x, y, H] of [
      [570, 241, 102],
      [604, 240, 207],
      [638, 235, 134],
      [665, 229, 183],
      [709, 253, 264],
      [732, 225, 166],
    ])
      pine(x, y, H, ink, true)
  }

  wildlife(scene, { g, path, disc, ink, wood, stone, reed, gold, line })

  if (scene === 'heron') {
    path('M0 240L130 240L286 274L388 284L507 278L557 253L625 228L720 223V290H0Z', ink)
    for (let i = 0; i < 122; i++) {
      const x = between(525, 759)
      const y = between(203, 269)
      path(`M${x} 290Q${x - 7} ${y} ${x - 42} ${y - 15}Q${x - 3} ${y} ${x + 5} 290Z`, i % 5 ? ink : stone)
    }
  } else if (scene === 'bear') {
    path('M0 247L212 275L315 266L346 248L379 237L433 235L487 228L546 226L584 215L720 198V290H0Z', ink)
    for (let i = 0; i < 84; i++) {
      const x = between(327, 721), y = 261 - (x - 327) * 0.098 + between(0, 54)
      const len = between(4, 25)
      path(`M${x} ${y}l${len * 0.5} -6l${len} 1l-7 2Z`, rand() < 0.33 ? stone : wood)
    }
  } else {
    if (scene === 'hare' || scene === 'fox') {
      path('M0 206L189 241L320 237L392 230L471 227L549 229L632 210L720 192V290H0Z', ink)
      // Wheat heads, seed capsules and a few late flowers.
      for (let i = 0; i < 305; i++) {
        const x = between(180, 751)
        const clearance = scene === 'fox' ? Math.max(0, Math.abs(x - 462) - 62) / 89 : Math.abs(x - 462) / 151
        const height = between(9, 106) * Math.min(1, clearance)
        const y = between(225, 293)
        const bend = between(-29, 8) * height / 90
        const color = i % 4 ? ink : i % 3 ? stone : hill
        path(`M${x} ${y}q0 -${height * 0.61} ${bend} -${height}`, color, 1.15)
        if (i % 4 === 0 && height > 28) {
          for (let j = 0; j < 6; j++) {
            const a = x + bend + (j % 2 ? 2.5 : -2.5) - (bend * j) / 16
            const b = y - height + j * 2.5
            path(`M${a} ${b}q-2 -6 -6 -6q0 5 6 6`, color)
          }
        } else if (i % 9 === 0) {
          disc(x + bend, y - height, between(1.5, 3.3), scene === 'hare' ? gold : slope)
        }
      }
    } else {
      path(
        'M0 240L106 241L162 251L240 262L312 280L363 274L395 261L405 250L426 245L467 236L493 232L575 224L635 214L720 225V290H0Z',
        ink,
      )
    }
    for (let i = 0; i < 650; i++) {
      const x = between(220, 720),
        y = x < 314 ? 262 + (x - 220) * 0.23 : x < 426 ? 280 - (x - 314) * 0.31 : 245 - (x - 426) * 0.13
      const base = y + between(-3, 28),
        f = between(1, 12) * (x > 425 && x < 546 ? 0.47 : 1)
      rule(x, base, x + between(-4, 4), base - f, rand() < 0.15 ? reed : ink, between(0.35, 1.35))
    }
    for (let i = 0; i < 17; i++) {
      const x = between(347, 720),
        y = between(268, 297),
        len = between(10, 55)
      rule(x, y, x + len * 0.4, y - len, stone, 0.75)
      for (let j = 0; j < 6; j++) {
        const a = x + j * 0.06 * len,
          b = y - j * 0.15 * len
        for (const d of [-1, 1]) path(`M${a} ${b}q${d * 3} -7 ${d * 8 + 2} -8q0 4 ${-d * 8 - 2} 8`, stone)
      }
    }
  }

  // Grain comes from a separate integer stream so the paper stays still.
  if (thumbnail) return
  const pixels = g.getImageData(0, 0, c.width, c.height)
  const p = pixels.data
  let grain = 812
  for (let i = 0; i < p.length; i += 4) {
    grain = (Math.imul(grain, 1664525) + 1013904223) | 0
    const n = ((grain >>> 24) + ((grain >>> 16) & 255) + ((grain >>> 8) & 255) - 382) / 15 +
      ((grain & 255) < 3 ? 22 : 0)
    p[i] += n
    p[i + 1] += n
    p[i + 2] += n
    const x = ((i / 4) % c.width) / scale
    const y = i / 4 / c.width / scale
    const k = Math.min(1, Math.max(0, (x - 5) / (212 + (h - y) * 0.22)))
    p[i + 3] = 255 * k * k * (3 - 2 * k)
  }
  g.putImageData(pixels, 0, 0)
}

export const Woodland = memo(function Woodland({
  theme, scene = 'moose', thumbnail = false,
}: {
  theme: ThemeMode
  scene?: WoodlandScene
  thumbnail?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const phone = window.matchMedia('(max-width: 600px)')
    const draw = () => paint(ref.current!, theme, scene, !thumbnail && phone.matches, thumbnail)
    draw()
    if (thumbnail) return
    phone.addEventListener('change', draw)
    return () => phone.removeEventListener('change', draw)
  }, [theme, scene, thumbnail])
  return <canvas className={thumbnail ? undefined : 'woodland'} data-scene={scene} ref={ref} aria-hidden="true" />
})

export function TodayMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 17.5H20.5" />
      <path d="M7.5 17.5a4.5 4.5 0 0 1 9 0" />
      <path d="M12 6.5v2.2" />
      <path d="M6.3 9.2l1.5 1.5" />
      <path d="M17.7 9.2l-1.5 1.5" />
    </svg>
  )
}
export function Mark() {
  return (
    <svg
      className="brandmark"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 6Q3 16 13 16L16 25L19 16Q29 16 28 6M10 5Q8 14 13 16M22 5Q24 14 19 16" />
    </svg>
  )
}
export function Frond() {
  const fronds: [number, number, number, number, number, number, number, number, number][] = [
    [4, 120, 22, 58, 62, 12, 10, 18, 0.95],
    [10, 120, 56, 72, 132, 38, 10, 16.5, 0.78],
    [18, 120, 84, 94, 170, 80, 8, 13, 0.56],
  ]
  return (
    <svg className="fern" viewBox="0 0 210 120" aria-hidden="true" fill="currentColor">
      {fronds.map(([x0, y0, cx, cy, x1, y1, pairs, reach, alpha], i) => {
        const at = (t: number) => {
          const u = 1 - t
          const x = u * u * x0 + 2 * u * t * cx + t * t * x1
          const y = u * u * y0 + 2 * u * t * cy + t * t * y1
          const dx = 2 * u * (cx - x0) + 2 * t * (x1 - cx)
          const dy = 2 * u * (cy - y0) + 2 * t * (y1 - cy)
          return { x, y, deg: (Math.atan2(dy, dx) * 180) / Math.PI }
        }
        const tip = at(1)
        return (
          <g key={i} opacity={alpha}>
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              d={`M${x0} ${y0} Q${cx} ${cy} ${x1} ${y1}`}
            />
            {Array.from({ length: pairs }, (_, j) => {
              const u = j / (pairs - 1)
              const t = 0.24 + u * 0.68
              const p = at(t)
              const len = reach * Math.pow(Math.sin(Math.PI * (0.14 + u * 0.78)), 0.75) * (1 - 0.22 * u)
              const w = len * 0.34
              return (
                <g key={j} transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${p.deg.toFixed(1)})`}>
                  {[-1, 1].map((side) => (
                    <path
                      key={side}
                      transform={`rotate(${side * 46})`}
                      d={`M0 0 Q${(len * 0.44).toFixed(1)} ${(side * -w).toFixed(1)} ${len.toFixed(1)} 0 Q${(len * 0.44).toFixed(1)} ${(side * w * 0.82).toFixed(1)} 0 0Z`}
                    />
                  ))}
                </g>
              )
            })}
            <path
              transform={`translate(${tip.x.toFixed(1)} ${tip.y.toFixed(1)}) rotate(${tip.deg.toFixed(1)})`}
              d={`M-1 0 Q${(reach * 0.3).toFixed(1)} -2.6 ${(reach * 0.56).toFixed(1)} 0 Q${(reach * 0.3).toFixed(1)} 2.6 -1 0Z`}
            />
          </g>
        )
      })}
    </svg>
  )
}
